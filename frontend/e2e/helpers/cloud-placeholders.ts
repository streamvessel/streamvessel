import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Windows only. Makes a Cloud Files sync root with placeholders in it, through the same API
 * OneDrive's Files On-Demand uses (`cldapi.dll`: CfRegisterSyncRoot, CfCreatePlaceholders), so a
 * test can see how a placeholder folder and file look to a listing without OneDrive signed in.
 * The directory is fully populated (no provider needs to answer a listing); nothing here can
 * hydrate a file, so a read of the placeholder file fails, and a test only lists.
 */
const SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
public static class SvCloudFiles {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct Registration {
        public uint StructSize;
        [MarshalAs(UnmanagedType.LPWStr)] public string ProviderName;
        [MarshalAs(UnmanagedType.LPWStr)] public string ProviderVersion;
        public IntPtr SyncRootIdentity; public uint SyncRootIdentityLength;
        public IntPtr FileIdentity; public uint FileIdentityLength;
        public Guid ProviderId;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct Policies {
        public uint StructSize;
        public ushort HydrationPrimary; public ushort HydrationModifier;
        public ushort PopulationPrimary; public ushort PopulationModifier;
        public uint InSync; public uint HardLink; public uint PlaceholderManagement;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct BasicInfo { public long CreationTime, LastAccessTime, LastWriteTime, ChangeTime; public uint FileAttributes; }
    [StructLayout(LayoutKind.Sequential)]
    public struct FsMetadata { public BasicInfo Basic; public long FileSize; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CreateInfo {
        [MarshalAs(UnmanagedType.LPWStr)] public string RelativeFileName;
        public FsMetadata Metadata;
        public IntPtr FileIdentity; public uint FileIdentityLength;
        public uint Flags; public int Result; public long CreateUsn;
    }
    [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
    static extern int CfRegisterSyncRoot(string path, ref Registration registration, ref Policies policies, uint flags);
    [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
    static extern int CfUnregisterSyncRoot(string path);
    [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
    static extern int CfCreatePlaceholders(string baseDirectory, [In, Out] CreateInfo[] infos, uint count, uint flags, out uint processed);

    static void Check(int hr, string what) { if (hr < 0) throw new Exception(what + " failed: 0x" + hr.ToString("X8")); }

    public static void Register(string root) {
        var registration = new Registration {
            StructSize = (uint)Marshal.SizeOf(typeof(Registration)),
            ProviderName = "Stream Vessel e2e", ProviderVersion = "1.0",
            ProviderId = new Guid("5d1b8f0e-6a39-4e1f-9a52-1f3f8b1c7a01"),
        };
        // Hydration FULL; population ALWAYS_FULL, so listing a folder asks no provider.
        var policies = new Policies { StructSize = (uint)Marshal.SizeOf(typeof(Policies)), HydrationPrimary = 2, PopulationPrimary = 3 };
        // CF_REGISTER_FLAG_DISABLE_ON_DEMAND_POPULATION_ON_ROOT
        Check(CfRegisterSyncRoot(root, ref registration, ref policies, 0x2), "CfRegisterSyncRoot");
    }

    public static void Unregister(string root) { CfUnregisterSyncRoot(root); }

    /** A placeholder folder or file named relative to base, marked in sync and fully populated. */
    public static void Create(string baseDirectory, string name, bool folder, long size) {
        var identity = Marshal.AllocHGlobal(4);
        try {
            long now = DateTime.Now.ToFileTime();
            var info = new CreateInfo {
                RelativeFileName = name,
                Metadata = new FsMetadata {
                    Basic = new BasicInfo { CreationTime = now, LastAccessTime = now, LastWriteTime = now, ChangeTime = now,
                                            FileAttributes = folder ? 0x10u : 0x80u },
                    FileSize = folder ? 0 : size,
                },
                FileIdentity = identity, FileIdentityLength = 4,
                // MARK_IN_SYNC, and for a folder DISABLE_ON_DEMAND_POPULATION
                Flags = folder ? 0x3u : 0x2u,
            };
            var infos = new[] { info };
            uint processed;
            Check(CfCreatePlaceholders(baseDirectory, infos, 1, 0, out processed), "CfCreatePlaceholders " + name);
            Check(infos[0].Result, "placeholder " + name);
        } finally {
            Marshal.FreeHGlobal(identity);
        }
    }
}
`;

function powershell(script: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-cf-'));
    const file = path.join(dir, 'cf.ps1');
    fs.writeFileSync(file, `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${SOURCE}\n'@\n${script}\n`);
    try {
        return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
            { encoding: 'utf8', timeout: 120_000 });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const quoted = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * Registers `root` (an empty folder) as a sync root and makes, inside it, a placeholder folder
 * `folder` holding a placeholder file `file`, and a placeholder file `file` beside it.
 */
export function makeCloudPlaceholders(root: string, folder: string, file: string): void {
    powershell([
        `[SvCloudFiles]::Register(${quoted(root)})`,
        `[SvCloudFiles]::Create(${quoted(root)}, ${quoted(folder)}, $true, 0)`,
        `[SvCloudFiles]::Create(${quoted(path.join(root, folder))}, ${quoted(file)}, $false, 5)`,
        `[SvCloudFiles]::Create(${quoted(root)}, ${quoted(file)}, $false, 5)`,
    ].join('\n'));
}

export function removeCloudPlaceholders(root: string): void {
    try {
        powershell(`[SvCloudFiles]::Unregister(${quoted(root)})`);
    } catch {
        // Best effort, at the end of a run on a throwaway runner.
    }
}

/** The reparse tag and attributes Windows reports for `target`, for the record (`fsutil reparsepoint query`). */
export function reparseReading(target: string): string {
    try {
        return execFileSync('fsutil', ['reparsepoint', 'query', target], { encoding: 'utf8', timeout: 20_000 }).trim();
    } catch (error) {
        return `fsutil failed: ${String((error as { stdout?: string }).stdout ?? (error as Error).message).trim()}`;
    }
}

/**
 * Whether `file` can be opened with no sharing at all: Windows refuses that while any other
 * handle to it is open, in this process or another, whatever that handle shares.
 */
export function openExclusively(file: string): boolean {
    try {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            `[IO.File]::Open(${quoted(file)}, 'Open', 'Read', 'None').Close()`], { stdio: 'pipe', timeout: 30_000 });
        return true;
    } catch {
        return false;
    }
}

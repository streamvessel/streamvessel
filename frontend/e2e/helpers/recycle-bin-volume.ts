import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A small NTFS volume whose Recycle Bin holds at most 1 MB, as the bin's Properties dialog sets
 * it: a VHD made with diskpart and the per-volume `MaxCapacity` value under
 * `HKCU\…\Explorer\BitBucket\Volume\{GUID}`, as spike 2 measured. Windows only, and as an
 * administrator, which the windows-latest runner is.
 */

function powershell(script: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-bin-'));
    const file = path.join(dir, 'bin.ps1');
    fs.writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${script}\n`);
    try {
        return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
            { encoding: 'utf8', timeout: 180_000 });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const quoted = (value: string) => `'${value.replace(/'/g, "''")}'`;

export interface BinVolume {
    /** `M:\`. */
    root: string;
    vhd: string;
    /** The folder it is mounted in, where it has no drive letter. */
    mountedAt?: string;
}

/** Makes the volume on `letter`, with a bin of at most `maxMb` megabytes. */
export function makeCappedVolume(letter: string, maxMb: number): BinVolume {
    if (fs.existsSync(`${letter}:\\`)) {
        // Made by an earlier worker of this run (a retry), and its bin already capped.
        return { root: `${letter}:\\`, vhd: '' };
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-vhd-'));
    const vhd = path.join(dir, 'capped.vhdx');
    powershell([
        `$script = Join-Path ${quoted(dir)} 'make.diskpart'`,
        '@(',
        `    'create vdisk file="${vhd}" maximum=128 type=expandable',`,
        `    'select vdisk file="${vhd}"',`,
        "    'attach vdisk',",
        "    'create partition primary',",
        "    'format fs=ntfs quick label=svcapped',",
        `    'assign letter=${letter}'`,
        ') | Set-Content -Encoding ascii $script',
        'diskpart /s $script | Out-Host',
        `$vol = Get-Volume -DriveLetter ${letter}`,
        "$guid = ([regex]'\\{[0-9a-fA-F-]+\\}').Match($vol.UniqueId).Value",
        '$key = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$guid"',
        'New-Item -Force $key | Out-Null',
        `New-ItemProperty -Force -Path $key -Name MaxCapacity -PropertyType DWord -Value ${maxMb} | Out-Null`,
        'Write-Host "BitBucket $key MaxCapacity=' + maxMb + '"',
    ].join('\n'));
    return { root: `${letter}:\\`, vhd };
}

/**
 * The same small volume, mounted in an empty folder instead of on a drive letter: `folder` is then
 * the volume's root, while the path above it is on another drive's volume. Its bin is capped at
 * `maxMb` too, so a file over that is one Windows would delete for good from there.
 */
export function makeFolderMountedVolume(folder: string, maxMb: number): BinVolume {
    fs.mkdirSync(folder, { recursive: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-vhd-'));
    const vhd = path.join(dir, 'mounted.vhdx');
    powershell([
        `$script = Join-Path ${quoted(dir)} 'make.diskpart'`,
        '@(',
        `    'create vdisk file="${vhd}" maximum=128 type=expandable',`,
        `    'select vdisk file="${vhd}"',`,
        "    'attach vdisk',",
        "    'create partition primary',",
        "    'format fs=ntfs quick label=svmounted',",
        `    'assign mount="${folder}"'`,
        ') | Set-Content -Encoding ascii $script',
        'diskpart /s $script | Out-Host',
        // What This PC itself reads a volume's GUID from (`recycle-bin.ts`).
        `$mounted = (mountvol ${quoted(folder.endsWith('\\') ? folder : `${folder}\\`)} /L | Out-String)`,
        "$guid = ([regex]'\\{[0-9a-fA-F-]+\\}').Match($mounted).Value",
        "if (-not $guid) { throw \"No volume is mounted at the folder: $mounted\" }",
        '$key = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$guid"',
        'New-Item -Force $key | Out-Null',
        `New-ItemProperty -Force -Path $key -Name MaxCapacity -PropertyType DWord -Value ${maxMb} | Out-Null`,
        'Write-Host "Mounted $guid; BitBucket $key MaxCapacity=' + maxMb + '"',
    ].join('\n'));
    return { root: folder, vhd, mountedAt: folder };
}

export function removeCappedVolume(volume: BinVolume): void {
    if (!volume?.vhd) {
        return;
    }
    try {
        const script = path.join(path.dirname(volume.vhd), 'remove.diskpart');
        if (volume.mountedAt) {
            execFileSync('mountvol', [volume.mountedAt.endsWith('\\') ? volume.mountedAt : `${volume.mountedAt}\\`, '/D'],
                { stdio: 'pipe', timeout: 60_000 });
        }
        fs.writeFileSync(script, `select vdisk file="${volume.vhd}"\r\ndetach vdisk\r\n`, 'ascii');
        execFileSync('diskpart', ['/s', script], { stdio: 'pipe', timeout: 120_000 });
        fs.rmSync(path.dirname(volume.vhd), { recursive: true, force: true });
    } catch {
        // Best effort, at the end of a run on a throwaway runner.
    }
}

/** The files in the volume's Recycle Bin (`$R…`, the bytes; their `$I…` twins hold the names), by size. */
export function binnedSizes(root: string): number[] {
    const out = powershell([
        `$bin = Join-Path ${quoted(root)} '$RECYCLE.BIN'`,
        'if (Test-Path -LiteralPath $bin) {',
        "    Get-ChildItem -LiteralPath $bin -Recurse -Force -File | Where-Object { $_.Name -like '$R*' } | ForEach-Object { $_.Length }",
        '}',
    ].join('\n'));
    return out.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(Number);
}

/**
 * Logs how long each step of the launch took, so a slow start can be placed from main.log alone.
 * The processor time beside it tells a step that worked from one that waited, on the disk or on a
 * machine busy with something else.
 */
export function startupSteps(
    write: (line: string) => void,
    now: () => number = () => performance.now(),
    cpuMs: () => number = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; },
): (step: string) => void {
    const start = now();
    let last = start;
    let lastCpu = cpuMs();
    return step => {
        const at = now();
        const cpu = cpuMs();
        write(`[startup] ${step}: ${Math.round(at - last)} ms (${Math.round(cpu - lastCpu)} ms of processor time), ${Math.round(at - start)} ms in all`);
        last = at;
        lastCpu = cpu;
    };
}

/** CPU usage of the own process */
export interface ProcessCpuUsage {
    /** CPU load since the previous measurement in percent, 100 is one fully used core */
    cpu: number;
    /** CPU time (user and system) since the start of the process in seconds */
    cpuTime: number;
}

/**
 * Measures the CPU usage of the own process
 *
 * Node.js reads the values directly from the OS, so no other process has to be started for them. `pidusage` started a
 * PowerShell for every measurement on a Windows without WMIC.
 */
export class ProcessCpuMeter {
    /** CPU time at the previous measurement in seconds */
    #lastCpuTime = 0;
    /** Uptime of the process at the previous measurement in seconds */
    #lastUptime = 0;

    /**
     * Measure the CPU usage, the first call returns the average load since the start of the process
     */
    measure(): ProcessCpuUsage {
        const { user, system } = process.cpuUsage();
        const cpuTime = (user + system) / 1_000_000;
        const uptime = process.uptime();

        const elapsed = uptime - this.#lastUptime;
        const cpu = elapsed > 0 ? ((cpuTime - this.#lastCpuTime) / elapsed) * 100 : 0;

        this.#lastCpuTime = cpuTime;
        this.#lastUptime = uptime;

        return { cpu, cpuTime };
    }
}

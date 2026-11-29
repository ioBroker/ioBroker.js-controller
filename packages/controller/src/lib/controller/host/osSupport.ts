/**
 * Whether the operating system of a host still gets security updates (ioBroker.admin#3535)
 *
 * The release comes from `/etc/os-release`, its support dates from the package `distro-info-data`
 * (`/usr/share/distro-info/debian.csv` and `ubuntu.csv`), which is installed together with `distro-info` by the
 * installer of ioBroker and is used by `iob diag` as well. Its dates are only as recent as the package, so with an
 * outdated package a warning just comes later.
 */

/** Directory of the data of the package distro-info-data */
export const DISTRO_INFO_DIR = '/usr/share/distro-info';

/** An Ubuntu release is "outdated" this many days before the end of its standard support */
const UBUNTU_OUTDATED_DAYS = 180;

/** One release of a distribution: a line of `debian.csv` or `ubuntu.csv` of distro-info-data */
export interface DistroRelease {
    /** e.g. `12` or `24.04 LTS`, empty for sid */
    version: string;
    /** e.g. `bookworm` or `noble`, as `VERSION_CODENAME` in `/etc/os-release` */
    series: string;
    /** Release date `YYYY-MM-DD`, empty if not released yet */
    release: string;
    /** End of the regular security support, empty if not known yet */
    eol: string;
    /** Debian: end of the long-term support (Debian LTS) */
    eolLts: string;
    /** Ubuntu: end of the standard support of the server edition */
    eolServer: string;
    /** Ubuntu: end of the Expanded Security Maintenance, only with Ubuntu Pro */
    eolEsm: string;
}

/**
 * - `supported`: gets security updates and is the current release
 * - `outdated`: still gets updates, but a newer release is out and the support ends soon or is limited already
 * - `unsupported`: no security updates any more
 */
export type OsSupportState = 'supported' | 'outdated' | 'unsupported';

/** Result of {@link getOsSupport} */
export interface OsSupport {
    /** How well the release is supported */
    state: OsSupportState;
    /** Explanation for the user, in English, the text of the notification */
    message: string;
}

/** Input of {@link getOsSupport} */
export interface OsSupportOptions {
    /** Content of `/etc/os-release`, parsed with {@link parseOsRelease} */
    osRelease: Record<string, string>;
    /** Content of `debian.csv`, parsed with {@link parseDistroInfoCsv} */
    debian?: DistroRelease[];
    /** Content of `ubuntu.csv`, parsed with {@link parseDistroInfoCsv} */
    ubuntu?: DistroRelease[];
    /** Today as `YYYY-MM-DD` */
    today: string;
}

/**
 * Parse `/etc/os-release` (lines `KEY=value`, the value optionally quoted)
 *
 * @param content content of the file
 */
export function parseOsRelease(content: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const line of content.split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (!match) {
            continue;
        }
        let value = match[2];
        if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
            value = value.slice(1, -1).replace(/\\(["'$`\\])/g, '$1');
        }
        result[match[1]] = value;
    }
    return result;
}

/**
 * Parse `debian.csv` or `ubuntu.csv` of distro-info-data. The columns are found by the header line, as Debian and
 * Ubuntu have different ones (`eol-lts` and `eol-server`, `eol-esm`)
 *
 * @param content content of the file
 */
export function parseDistroInfoCsv(content: string): DistroRelease[] {
    const lines = content.split(/\r?\n/).filter(line => line.trim());
    const header = (lines.shift() ?? '').split(',').map(name => name.trim());
    const column = (row: string[], name: string): string => {
        const index = header.indexOf(name);
        return index === -1 ? '' : (row[index] ?? '').trim();
    };

    return lines.map(line => {
        const row = line.split(',');
        return {
            version: column(row, 'version'),
            series: column(row, 'series'),
            release: column(row, 'release'),
            eol: column(row, 'eol'),
            eolLts: column(row, 'eol-lts'),
            eolServer: column(row, 'eol-server'),
            eolEsm: column(row, 'eol-esm'),
        };
    });
}

/**
 * The newest release that is out already
 *
 * @param releases all releases of the distribution
 * @param today `YYYY-MM-DD`
 * @param filter only releases matching it, e.g. the LTS releases of Ubuntu
 */
function getNewestRelease(
    releases: DistroRelease[],
    today: string,
    filter: (release: DistroRelease) => boolean = () => true,
): DistroRelease | undefined {
    return releases
        .filter(release => release.version && release.release && release.release <= today && filter(release))
        .sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : 0))[0];
}

/**
 * The later one of two dates `YYYY-MM-DD`, an empty one is ignored
 *
 * @param a first date
 * @param b second date
 */
function laterDate(a: string, b: string): string {
    return a > b ? a : b;
}

/**
 * Days from one date `YYYY-MM-DD` to another
 *
 * @param from first date
 * @param to second date
 */
function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/**
 * Determine whether the operating system still gets security updates
 *
 * Debian and the distributions based on it (Raspberry Pi OS, DietPi, ...) are checked with `debian.csv`, Ubuntu and
 * its derivatives (Linux Mint, Pop!_OS, ...) with `ubuntu.csv`. Returns null for other distributions, an unknown
 * release, or testing and sid.
 *
 * @param options release of the system, data of distro-info and the date of today
 */
export function getOsSupport(options: OsSupportOptions): OsSupport | null {
    const { osRelease, today } = options;
    const ids = [osRelease.ID, ...(osRelease.ID_LIKE ?? '').split(/\s+/)].filter(Boolean).map(id => id.toLowerCase());
    const name = osRelease.PRETTY_NAME || osRelease.NAME || 'The operating system';

    const ubuntuSeries = osRelease.UBUNTU_CODENAME || (ids[0] === 'ubuntu' ? osRelease.VERSION_CODENAME : '');
    if (ubuntuSeries) {
        return options.ubuntu ? getUbuntuSupport(name, ubuntuSeries.toLowerCase(), options.ubuntu, today) : null;
    }

    // e.g. LMDE names the Debian release in DEBIAN_CODENAME
    const debianSeries = osRelease.DEBIAN_CODENAME || osRelease.VERSION_CODENAME;
    if (debianSeries && (ids.includes('debian') || ids.includes('raspbian'))) {
        return options.debian ? getDebianSupport(name, debianSeries.toLowerCase(), options.debian, today) : null;
    }

    return null;
}

/**
 * Support of a Debian release: after the regular security support (`eol`) there is Debian LTS (`eol-lts`), whose
 * updates come from the usual repositories. ELTS is a commercial offer and not counted.
 *
 * @param name name of the system, e.g. `Debian GNU/Linux 12 (bookworm)`
 * @param series codename of the release, e.g. `bookworm`
 * @param releases content of debian.csv
 * @param today `YYYY-MM-DD`
 */
function getDebianSupport(name: string, series: string, releases: DistroRelease[], today: string): OsSupport | null {
    const release = releases.find(item => item.series === series);
    // unknown, testing or sid
    if (!release?.version || !release.release || release.release > today) {
        return null;
    }
    const newest = getNewestRelease(releases, today);
    const target = newest && newest.series !== series ? `${newest.series} (Debian ${newest.version})` : '';
    const upgradeTo = target ? ` to ${target}` : '';

    if (release.eol && release.eol <= today) {
        if (release.eolLts && release.eolLts > today) {
            return {
                state: 'outdated',
                message: `${name} only gets long-term support (Debian LTS) until ${release.eolLts}, the regular security support ended on ${release.eol}. Please plan the upgrade of the operating system${upgradeTo}.`,
            };
        }
        return {
            state: 'unsupported',
            message: `${name} no longer gets security updates, its support ended on ${release.eolLts || release.eol}. Please upgrade the operating system${upgradeTo}.`,
        };
    }

    if (target) {
        const until = release.eol ? `, its security support ends on ${release.eol}` : '';
        return {
            state: 'outdated',
            message: `${name} is no longer the current release, ${target} is available${until}. Please plan the upgrade of the operating system.`,
        };
    }

    return { state: 'supported', message: `${name} gets security updates` };
}

/**
 * Support of an Ubuntu release: the standard support ends with `eol` (desktop) or `eol-server`, the later one counts.
 * The Expanded Security Maintenance (`eol-esm`) needs Ubuntu Pro, so a release in it is unsupported, with a hint.
 *
 * @param name name of the system, e.g. `Ubuntu 22.04.5 LTS`
 * @param series codename of the release, e.g. `jammy`
 * @param releases content of ubuntu.csv
 * @param today `YYYY-MM-DD`
 */
function getUbuntuSupport(name: string, series: string, releases: DistroRelease[], today: string): OsSupport | null {
    const release = releases.find(item => item.series === series);
    // unknown or not released yet
    if (!release?.release || release.release > today) {
        return null;
    }
    const newestLts = getNewestRelease(releases, today, item => item.version.includes('LTS'));
    const target = newestLts && newestLts.series !== series ? `Ubuntu ${newestLts.version} (${newestLts.series})` : '';
    const upgradeTo = target ? ` to ${target}` : '';
    const eol = laterDate(release.eol, release.eolServer);

    if (eol && eol <= today) {
        const esm =
            release.eolEsm && release.eolEsm > today
                ? ` Security updates are only available with Ubuntu Pro (ESM) until ${release.eolEsm}.`
                : '';
        return {
            state: 'unsupported',
            message: `${name} no longer gets updates since ${eol}.${esm} Please upgrade the operating system${upgradeTo}.`,
        };
    }

    if (eol && daysBetween(today, eol) <= UBUNTU_OUTDATED_DAYS) {
        return {
            state: 'outdated',
            message: `${name} gets updates only until ${eol}. Please plan the upgrade of the operating system${upgradeTo}.`,
        };
    }

    return { state: 'supported', message: `${name} gets updates` };
}

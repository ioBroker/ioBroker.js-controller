import assert from 'node:assert/strict';

import { getOsSupport, parseDistroInfoCsv, parseOsRelease } from './osSupport.js';

// excerpts of distro-info-data
const DEBIAN_CSV = `version,codename,series,created,release,eol,eol-lts,eol-elts
10,Buster,buster,2017-06-17,2019-07-06,2022-09-10,2024-06-30,2029-06-30
11,Bullseye,bullseye,2019-07-06,2021-08-14,2024-08-14,2026-08-31,2031-06-30
12,Bookworm,bookworm,2021-08-14,2023-06-10,2026-07-11,2028-06-30,2033-06-30
13,Trixie,trixie,2023-06-10,2025-08-09,2028-08-09,2030-06-30,2035-06-30
14,Forky,forky,2025-08-09
,Sid,sid,1993-08-16
`;

const UBUNTU_CSV = `version,codename,series,created,release,eol,eol-server,eol-esm,eol-legacy
20.04 LTS,Focal Fossa,focal,2019-10-17,2020-04-23,2025-05-29,2025-05-29,2030-04-23,2035-04-26
22.04 LTS,Jammy Jellyfish,jammy,2021-10-14,2022-04-21,2027-06-01,2027-06-01,2032-04-21,2037-04-30
24.04 LTS,Noble Numbat,noble,2023-10-12,2024-04-25,2029-05-31,2029-05-31,2034-04-25,2039-04-28
25.10,Questing Quokka,questing,2025-04-17,2025-10-09,2026-07-09
26.04 LTS,Resolute Raccoon,resolute,2025-10-09,2026-04-23,2031-05-29,2031-05-29,2036-04-23,2041-04-30
`;

const debian = parseDistroInfoCsv(DEBIAN_CSV);
const ubuntu = parseDistroInfoCsv(UBUNTU_CSV);

/**
 * os-release of a Debian release
 *
 * @param version e.g. 12
 * @param codename e.g. bookworm
 */
function debianRelease(version: number, codename: string): string {
    return `PRETTY_NAME="Debian GNU/Linux ${version} (${codename})"
NAME="Debian GNU/Linux"
VERSION_ID="${version}"
VERSION="${version} (${codename})"
VERSION_CODENAME=${codename}
ID=debian
HOME_URL="https://www.debian.org/"`;
}

describe('lib/controller/host/osSupport: parsing', () => {
    it('reads quoted and unquoted values of os-release', () => {
        const osRelease = parseOsRelease(`${debianRelease(12, 'bookworm')}\n# comment\n\nNAME_ESCAPED="a \\"b\\""`);
        assert.equal(osRelease.PRETTY_NAME, 'Debian GNU/Linux 12 (bookworm)');
        assert.equal(osRelease.VERSION_CODENAME, 'bookworm');
        assert.equal(osRelease.ID, 'debian');
        assert.equal(osRelease.NAME_ESCAPED, 'a "b"');
    });

    it('finds the columns of debian.csv and ubuntu.csv by their header', () => {
        const bookworm = debian.find(release => release.series === 'bookworm');
        assert.deepEqual(bookworm, {
            version: '12',
            series: 'bookworm',
            release: '2023-06-10',
            eol: '2026-07-11',
            eolLts: '2028-06-30',
            eolServer: '',
            eolEsm: '',
        });
        const jammy = ubuntu.find(release => release.series === 'jammy');
        assert.equal(jammy?.eolServer, '2027-06-01');
        assert.equal(jammy?.eolEsm, '2032-04-21');
        assert.equal(jammy?.eolLts, '');
    });
});

describe('lib/controller/host/osSupport: Debian', () => {
    const check = (version: number, codename: string, today: string): ReturnType<typeof getOsSupport> =>
        getOsSupport({ osRelease: parseOsRelease(debianRelease(version, codename)), debian, ubuntu, today });

    it('the current stable release is supported', () => {
        assert.equal(check(13, 'trixie', '2026-11-29')?.state, 'supported');
    });

    it('oldstable before the end of its security support is outdated', () => {
        const support = check(12, 'bookworm', '2026-01-15');
        assert.equal(support?.state, 'outdated');
        assert.match(support.message, /is no longer the current release, trixie \(Debian 13\) is available/);
        assert.match(support.message, /security support ends on 2026-07-11/);
    });

    it('a release with only Debian LTS left is outdated', () => {
        const support = check(12, 'bookworm', '2026-11-29');
        assert.equal(support?.state, 'outdated');
        assert.match(support.message, /only gets long-term support \(Debian LTS\) until 2028-06-30/);
        assert.match(support.message, /upgrade of the operating system to trixie \(Debian 13\)/);
    });

    it('a release after the end of Debian LTS is unsupported', () => {
        const support = check(11, 'bullseye', '2026-11-29');
        assert.equal(support?.state, 'unsupported');
        assert.equal(
            support?.message,
            'Debian GNU/Linux 11 (bullseye) no longer gets security updates, its support ended on 2026-08-31. Please upgrade the operating system to trixie (Debian 13).',
        );
    });

    it('the stable release was oldstable only from the release of the next one on', () => {
        assert.equal(check(12, 'bookworm', '2025-08-08')?.state, 'supported');
        assert.equal(check(12, 'bookworm', '2025-08-09')?.state, 'outdated');
    });

    it('testing, sid and unknown releases are not judged', () => {
        assert.equal(check(14, 'forky', '2026-11-29'), null);
        assert.equal(check(0, 'sid', '2026-11-29'), null);
        assert.equal(check(99, 'unknown', '2026-11-29'), null);
    });

    it('checks Raspberry Pi OS (raspbian) and derivatives naming the Debian release', () => {
        const raspbian = getOsSupport({
            osRelease: parseOsRelease(
                'PRETTY_NAME="Raspbian GNU/Linux 11 (bullseye)"\nID=raspbian\nID_LIKE=debian\nVERSION_CODENAME=bullseye',
            ),
            debian,
            today: '2026-11-29',
        });
        assert.equal(raspbian?.state, 'unsupported');
        assert.match(raspbian.message, /^Raspbian GNU\/Linux 11 \(bullseye\) no longer gets security updates/);

        const lmde = getOsSupport({
            osRelease: parseOsRelease(
                'PRETTY_NAME="LMDE 6 (faye)"\nID=linuxmint\nID_LIKE=debian\nVERSION_CODENAME=faye\nDEBIAN_CODENAME=bookworm',
            ),
            debian,
            today: '2026-11-29',
        });
        assert.equal(lmde?.state, 'outdated');
    });

    it('is not judged without the data of Debian', () => {
        assert.equal(
            getOsSupport({ osRelease: parseOsRelease(debianRelease(11, 'bullseye')), today: '2026-11-29' }),
            null,
        );
    });
});

describe('lib/controller/host/osSupport: Ubuntu', () => {
    const check = (osRelease: string, today: string): ReturnType<typeof getOsSupport> =>
        getOsSupport({ osRelease: parseOsRelease(osRelease), debian, ubuntu, today });
    const ubuntuRelease = (name: string, codename: string): string =>
        `PRETTY_NAME="${name}"\nNAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\nVERSION_CODENAME=${codename}\nUBUNTU_CODENAME=${codename}`;

    it('an LTS release within its standard support is supported', () => {
        assert.equal(check(ubuntuRelease('Ubuntu 24.04.3 LTS', 'noble'), '2026-11-29')?.state, 'supported');
    });

    it('a release whose standard support ends within half a year is outdated', () => {
        const support = check(ubuntuRelease('Ubuntu 22.04.5 LTS', 'jammy'), '2027-01-10');
        assert.equal(support?.state, 'outdated');
        assert.equal(
            support?.message,
            'Ubuntu 22.04.5 LTS gets updates only until 2027-06-01. Please plan the upgrade of the operating system to Ubuntu 26.04 LTS (resolute).',
        );
        assert.equal(check(ubuntuRelease('Ubuntu 22.04.5 LTS', 'jammy'), '2026-11-29')?.state, 'supported');
    });

    it('a release after its standard support is unsupported, with the hint to ESM', () => {
        const support = check(ubuntuRelease('Ubuntu 20.04.6 LTS', 'focal'), '2026-11-29');
        assert.equal(support?.state, 'unsupported');
        assert.match(support.message, /no longer gets updates since 2025-05-29/);
        assert.match(support.message, /only available with Ubuntu Pro \(ESM\) until 2030-04-23/);
    });

    it('an interim release without ESM is unsupported after its end', () => {
        const support = check(ubuntuRelease('Ubuntu 25.10', 'questing'), '2026-11-29');
        assert.equal(support?.state, 'unsupported');
        assert.doesNotMatch(support.message, /ESM/);
    });

    it('checks derivatives by UBUNTU_CODENAME, not by the Debian data', () => {
        const support = check(
            'PRETTY_NAME="Linux Mint 21.3"\nID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_CODENAME=virginia\nUBUNTU_CODENAME=jammy',
            '2026-11-29',
        );
        assert.equal(support?.state, 'supported');
    });
});

describe('lib/controller/host/osSupport: other systems', () => {
    it('does not judge other distributions', () => {
        assert.equal(
            getOsSupport({
                osRelease: parseOsRelease('NAME="Alpine Linux"\nID=alpine\nVERSION_ID=3.20.0'),
                debian,
                ubuntu,
                today: '2026-11-29',
            }),
            null,
        );
    });
});

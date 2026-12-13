import assert from 'node:assert/strict';
import { ProgressBar } from '@/lib/progressBar.js';

/** What the bar writes after a line, to erase the rest of a longer one */
const CLEAR_TO_END = '\u001B[K';

/** A terminal which records what is written to it */
interface FakeTerminal {
    /** The stream handed to the bar */
    stream: NodeJS.WriteStream;
    /** Everything written so far */
    written: string[];
}

/**
 * A stream as a terminal of the given width reports it
 *
 * @param columns the width the stream reports
 */
function terminal(columns: number): FakeTerminal {
    const written: string[] = [];
    const stream = {
        isTTY: true,
        columns,
        write: (chunk: string): boolean => {
            written.push(chunk);
            return true;
        },
    } as unknown as NodeJS.WriteStream;
    return { stream, written };
}

/**
 * The text of a drawn line, without the control characters around it
 *
 * @param chunk what the bar wrote for one redraw
 */
function visible(chunk: string): string {
    let line = chunk.startsWith('\r') ? chunk.slice(1) : chunk;
    if (line.endsWith('\n')) {
        line = line.slice(0, -1);
    }
    return line.endsWith(CLEAR_TO_END) ? line.slice(0, -CLEAR_TO_END.length) : line;
}

describe('ProgressBar', () => {
    it('is supported on a terminal only', () => {
        assert.equal(ProgressBar.isSupported({ isTTY: true } as NodeJS.WriteStream), true);
        assert.equal(ProgressBar.isSupported({ isTTY: false } as NodeJS.WriteStream), false);
        assert.equal(ProgressBar.isSupported({} as NodeJS.WriteStream), false);
    });

    it('leaves room in a wide terminal, whose reported width may be more than it shows', () => {
        // the report of the forum: Node.js said 120 columns, the window wrapped at 110
        const { stream, written } = terminal(120);
        const bar = new ProgressBar('vis-2', 619, stream);

        bar.update(1);
        bar.finish();

        for (const chunk of written) {
            assert.ok(visible(chunk).length < 110, `"${visible(chunk)}" would wrap at 110 columns`);
        }
        assert.equal(visible(written[1]), `vis-2 [${'█'.repeat(40)}] 100% (619/619)`);
    });

    it('keeps the line within a narrow terminal', () => {
        const { stream, written } = terminal(50);
        const bar = new ProgressBar('vis-2.admin', 14, stream);

        bar.update(7);
        bar.finish();

        for (const chunk of written) {
            assert.ok(visible(chunk).length < 50, `"${visible(chunk)}" would wrap at 50 columns`);
        }
        assert.match(visible(written[0]), /^vis-2\.admin \[█+░+\] {2}50% \(7\/14\)$/);
    });

    it('prints only the numbers when there is no room for a bar', () => {
        const { stream, written } = terminal(30);
        const bar = new ProgressBar('vis-2.admin', 14, stream);

        bar.finish();

        assert.equal(written[0], `\rvis-2.admin 100% (14/14)${CLEAR_TO_END}\n`);
    });
});

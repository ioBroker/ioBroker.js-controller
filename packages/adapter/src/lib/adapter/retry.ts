import { setTimeout as wait } from 'node:timers/promises';

/** Pause before the next attempt, in ms */
const RETRY_INTERVAL = 200;

/**
 * Try something again until it works or the time is over
 *
 * @param attempt what to do
 * @param limitMs when to give up, in ms. An attempt without an answer is ended by then too
 * @param isAborted whether nobody needs the result anymore
 * @returns the result of the first attempt that worked
 * @throws the error of the last attempt
 */
export async function retryUntil<T>(attempt: () => Promise<T>, limitMs: number, isAborted: () => boolean): Promise<T> {
    const end = Date.now() + limitMs;
    while (true) {
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                attempt(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error(`no answer within ${limitMs} ms`)),
                        Math.max(0, end - Date.now()),
                    );
                }),
            ]);
        } catch (e) {
            if (isAborted() || Date.now() + RETRY_INTERVAL >= end) {
                throw e;
            }
        } finally {
            clearTimeout(timer);
        }
        await wait(RETRY_INTERVAL);
    }
}

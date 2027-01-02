import { PAGE_TEXTS } from './pageTexts.js';

/** What this host does instead of running ioBroker */
export interface PageState {
    /**
     * - `slave`: the other host is the master
     * - `waiting`: there is no master, or this host does not know it
     * - `ended`: the user has ended the pair, and the other host goes on alone
     * - `noService`: the agent does not run
     */
    type: 'slave' | 'waiting' | 'ended' | 'noService';
    /** Address of the other host */
    partner: string;
    /** Whether ioBroker runs on the other host */
    isRunningThere: boolean;
    /** Whether this host has everything it needs to take over */
    isSynchronized: boolean;
    /** What this host waits for or what the user can do, in English like on the console. Null if there is nothing to say */
    details: string | null;
}

/** What {@link createPage} needs */
export interface PageOptions {
    /** What this host does */
    state: PageState;
    /** Name and address of this host */
    host: string;
    /** Address of admin on the other host, null if it does not run there */
    adminUrl: string | null;
    /** Language of the user */
    language: ioBroker.Languages;
    /** Only the script with this value may run */
    nonce: string;
}

/** Set in every answer, so the page knows whether it is still there or admin has taken its place */
export const PAGE_HEADER = 'x-iobroker-redundancy';
/** Address of admin on the other host. An admin that was open in a browser when the role has moved offers it */
export const PAGE_URL_HEADER = 'x-iobroker-redundancy-url';

/** Milliseconds between two updates of the page in the browser */
const UPDATE_INTERVAL = 3_000;

const LOGO =
    '<svg viewBox="83 82.9 482.3 487.3" aria-hidden="true"><path fill="#164477" class="ring" d="M386,91v68.6c68.2,25.1,117,90.5,117,167c0,98.1-80.2,177.9-178.7,177.9s-178.7-79.8-178.7-177.9c0-76.5,48.8-141.9,117-167V91C159.2,118.5,83.1,213.5,83.1,326.5c0,134.6,107.9,243.7,241.1,243.7s241.1-109.1,241.1-243.7C565.3,213.5,489.2,118.5,386,91z"/><path fill="#39c" d="M324.2,148.6c12.4,0,24.5,1.3,36.3,3.7V85.6c-11.8-1.8-23.9-2.7-36.3-2.7s-24.4,0.9-36.3,2.7v66.7C299.7,149.9,311.8,148.6,324.2,148.6z"/><path fill="#39c" d="M324.2,175.3c-12.5,0-24.6,1.5-36.2,4.4v291c11.6,2.9,23.8,4.4,36.2,4.4c12.5,0,24.6-1.5,36.3-4.4v-291C348.9,176.9,336.7,175.3,324.2,175.3z"/></svg>';

const STYLE = `
:root { color-scheme: light dark; --back: #eef1f5; --card: #fff; --text: #1c2430; --soft: #5b6675; --line: #d8dee7; --ring: #164477; }
@media (prefers-color-scheme: dark) { :root { --back: #10151d; --card: #1b2433; --text: #edf1f7; --soft: #a3afc0; --line: #2f3b4e; --ring: #4d86c6; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--back); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { width: 100%; max-width: 520px; padding: 32px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; }
svg { width: 44px; height: 44px; display: block; margin-bottom: 20px; }
.ring { fill: var(--ring); }
h1 { margin: 0; font-size: 22px; line-height: 1.3; }
p { margin: 12px 0 0; }
.soft { color: var(--soft); font-size: 14px; }
.details { padding: 12px; border: 1px solid var(--line); border-radius: 8px; font-size: 14px; overflow-wrap: anywhere; }
code { padding: 1px 4px; border-radius: 4px; background: var(--back); font: 13px ui-monospace, monospace; }
a { display: inline-block; margin-top: 20px; padding: 10px 20px; border-radius: 8px; background: #1a6fd4; color: #fff; font-weight: 600; text-decoration: none; }
a:focus-visible { outline: 3px solid #7db4f5; outline-offset: 2px; }`;

/** Shows what is new, and admin as soon as it is here. The part after `#` says which tab of admin is wanted */
const SCRIPT = `
const keepTab = () => document.querySelectorAll('a').forEach(link => (link.hash = location.hash));
const update = async () => {
    try {
        const answer = await fetch(location.href, { cache: 'no-store', headers: { accept: 'text/html' } });
        if (!answer.headers.has('${PAGE_HEADER}')) {
            return location.reload();
        }
        const main = new DOMParser().parseFromString(await answer.text(), 'text/html').querySelector('main');
        const former = document.querySelector('main');
        if (main && main.innerHTML !== former.dataset.html) {
            main.dataset.html = main.innerHTML;
            former.replaceWith(main);
            keepTab();
        }
    } catch {
        // nobody is here for a moment
    }
    setTimeout(update, ${UPDATE_INTERVAL});
};
keepTab();
document.querySelector('main').dataset.html = document.querySelector('main').innerHTML;
setTimeout(update, ${UPDATE_INTERVAL});`;

/**
 * Write a text into HTML
 *
 * @param text the text
 */
function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}

/**
 * Show the commands in a text as on the console
 *
 * @param html the text, the commands are in backticks
 */
function markCommands(html: string): string {
    return html.replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Get what the page says, one paragraph per entry
 *
 * @param state what this host does
 * @param language language of the user
 */
export function describeState(state: PageState, language: ioBroker.Languages): { title: string; texts: string[] } {
    const t = PAGE_TEXTS[language] ?? PAGE_TEXTS.en;
    const { partner } = state;
    switch (state.type) {
        case 'slave':
            return {
                title: t.isSlave,
                texts: [t.runsThere.replace('%s', partner), state.isSynchronized ? t.canTakeOver : t.isCopying],
            };
        case 'ended':
            return { title: t.hasEnded, texts: [t.goesOnThere.replace('%s', partner)] };
        case 'noService':
            return { title: t.noService, texts: [t.needsService] };
        case 'waiting':
            return { title: t.isWaiting, texts: state.isRunningThere ? [t.runsThere.replace('%s', partner)] : [] };
    }
}

/**
 * Create the page that a host shows instead of admin
 *
 * @param options what it has to show
 */
export function createPage({ state, host, adminUrl, language, nonce }: PageOptions): string {
    const { title, texts } = describeState(state, language);
    const { open, hint } = PAGE_TEXTS[language] ?? PAGE_TEXTS.en;
    return `<!DOCTYPE html>
<html lang="${escapeHtml(language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ioBroker: ${escapeHtml(host)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${LOGO}
<h1>${escapeHtml(title)}</h1>
${texts.map(text => `<p>${escapeHtml(text)}</p>`).join('\n')}
${state.details ? `<p class="details" lang="en">${markCommands(escapeHtml(state.details))}</p>` : ''}
${adminUrl ? `<a href="${escapeHtml(adminUrl)}">${escapeHtml(open)}</a>` : ''}
<p class="soft">${escapeHtml(host)} · ${escapeHtml(hint)}</p>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}

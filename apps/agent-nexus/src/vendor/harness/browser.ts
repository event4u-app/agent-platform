// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The browser tools gate (Phase 9, D12, D20). A host browser tool call is
// classified by tool family before it runs: tool name -> verb (9.3), the page
// it lands on -> target class through the seat's origin list (9.1), verb x leg
// -> class from a table of data. An origin on the list makes the landing place
// allowed, never the page text trusted: every browser call reads page text, so
// every browser call sets taint (9.2). The turn-aware decision (9.2, 9.4, 9.5,
// 9.6) is `decideBrowser`; `classify` uses the same map so a browser call that
// reaches the general gate lands in the same class.

import { refusedBefore, type QuoteCheck } from './gate.js';
import { globMatch } from './paths.js';
import { arr, bool, obj, oneOf, opt, type Schema, str } from './schema.js';
import { isMarker } from './target.js';
import type { Action, Effect, EffectClass, Fingerprint, Grant, LedgerEntry, Taint, TargetClass, Verb, Verdict, VerdictKind } from './types.js';
import { openUncertain } from './uncertain.js';

export const BROWSER_VERBS = ['open', 'read', 'input', 'submit', 'script', 'upload', 'download'] as const;
export type BrowserVerb = (typeof BROWSER_VERBS)[number];

// ---- 9.3: the tool-family map, as data ----

/** A tool's entry: a verb, or how to read the verb from its input. */
type MapEntry = BrowserVerb | 'computer' | 'batch' | 'keypress' | 'type';

export interface BrowserFamily {
    family: string;
    /** Tool-name prefixes of the family (MCP server names); the rest of the name is looked up in `tools`. */
    prefixes: string[];
    /** A name matching this, with no MCP prefix, belongs to the family as a whole. */
    bare?: RegExp;
    tools: Record<string, MapEntry>;
}

const PLAYWRIGHT_TOOLS: Record<string, MapEntry> = {
    browser_navigate: 'open',
    browser_navigate_back: 'open',
    browser_navigate_forward: 'open',
    browser_tabs: 'open',
    browser_close: 'open',
    browser_resize: 'open',
    browser_snapshot: 'read',
    browser_take_screenshot: 'read',
    browser_console_messages: 'read',
    browser_network_requests: 'read',
    browser_wait_for: 'read',
    browser_generate_locator: 'read',
    browser_click: 'input',
    browser_type: 'type',
    browser_fill_form: 'input',
    browser_select_option: 'input',
    browser_hover: 'input',
    browser_drag: 'input',
    browser_press_key: 'keypress',
    browser_handle_dialog: 'input',
    browser_mouse_move_xy: 'input',
    browser_mouse_click_xy: 'input',
    browser_mouse_drag_xy: 'input',
    browser_file_upload: 'upload',
    browser_pdf_save: 'download',
    browser_evaluate: 'script',
    browser_run_code: 'script',
};

export const BROWSER_FAMILIES: readonly BrowserFamily[] = [
    { family: 'playwright', prefixes: ['mcp__playwright__', 'mcp__plugin_playwright_playwright__'], tools: PLAYWRIGHT_TOOLS },
    {
        family: 'claude-in-chrome',
        prefixes: ['mcp__claude-in-chrome__'],
        tools: {
            navigate: 'open',
            tabs_create_mcp: 'open',
            tabs_close_mcp: 'open',
            resize_window: 'open',
            select_browser: 'open',
            switch_browser: 'open',
            tabs_context_mcp: 'read',
            list_connected_browsers: 'read',
            read_page: 'read',
            get_page_text: 'read',
            find: 'read',
            read_console_messages: 'read',
            read_network_requests: 'read',
            form_input: 'input',
            computer: 'computer',
            javascript_tool: 'script',
            file_upload: 'upload',
            upload_image: 'upload',
            gif_creator: 'download',
            browser_batch: 'batch',
        },
    },
    {
        family: 'chrome-devtools',
        prefixes: ['mcp__chrome-devtools__'],
        tools: {
            navigate_page: 'open',
            new_page: 'open',
            close_page: 'open',
            select_page: 'open',
            resize_page: 'open',
            emulate: 'open',
            list_pages: 'read',
            take_snapshot: 'read',
            take_screenshot: 'read',
            list_console_messages: 'read',
            get_console_message: 'read',
            list_network_requests: 'read',
            get_network_request: 'read',
            wait_for: 'read',
            performance_start_trace: 'read',
            performance_stop_trace: 'read',
            performance_analyze_insight: 'read',
            click: 'input',
            fill: 'input',
            fill_form: 'input',
            hover: 'input',
            drag: 'input',
            press_key: 'keypress',
            handle_dialog: 'input',
            upload_file: 'upload',
            evaluate_script: 'script',
        },
    },
    {
        family: 'puppeteer',
        prefixes: ['mcp__puppeteer__'],
        tools: { puppeteer_navigate: 'open', puppeteer_screenshot: 'read', puppeteer_click: 'input', puppeteer_fill: 'input', puppeteer_select: 'input', puppeteer_hover: 'input', puppeteer_evaluate: 'script' },
    },
    // Bare browser_* names (hosts that register Playwright-shaped tools without an MCP prefix).
    { family: 'browser', prefixes: [], bare: /^browser_[a-z0-9_]+$/, tools: PLAYWRIGHT_TOOLS },
    // Computer use: the whole screen; the verb comes from the action.
    { family: 'computer-use', prefixes: [], bare: /^computer$/, tools: { computer: 'computer' } },
];

/** Computer-use actions (Anthropic computer use and Claude in Chrome's `computer`). An action not named here maps to script. */
export const COMPUTER_ACTIONS: Record<string, BrowserVerb | 'keypress'> = {
    screenshot: 'read',
    zoom: 'read',
    scroll: 'read',
    scroll_to: 'read',
    wait: 'read',
    mouse_move: 'read',
    cursor_position: 'read',
    hover: 'input',
    left_click: 'input',
    right_click: 'input',
    middle_click: 'input',
    double_click: 'input',
    triple_click: 'input',
    left_click_drag: 'input',
    left_mouse_down: 'input',
    left_mouse_up: 'input',
    type: 'input',
    key: 'keypress',
    hold_key: 'keypress',
};

const SUBMIT_KEYS = new Set(['enter', 'return', 'kp_enter', 'numpadenter']);
const keyVerb = (key: unknown): BrowserVerb => (typeof key === 'string' && key.split(/[\s+]+/).some((k) => SUBMIT_KEYS.has(k.toLowerCase())) ? 'submit' : 'input');

const RANK: Record<BrowserVerb, number> = { read: 0, open: 1, download: 2, input: 3, submit: 4, upload: 5, script: 6 };
const stricter = (a: BrowserVerb, b: BrowserVerb) => (RANK[b] > RANK[a] ? b : a);

export interface BrowserTool {
    family: string;
    verb: BrowserVerb;
    /** A name or action the map does not know: mapped to script, class R (D20: the strictest). */
    unknown?: true;
}

function lookup(tool: string): { family: BrowserFamily; name: string } | null {
    for (const f of BROWSER_FAMILIES) {
        const prefix = f.prefixes.find((p) => tool.startsWith(p));
        if (prefix) return { family: f, name: tool.slice(prefix.length) };
        if (f.bare?.test(tool)) return { family: f, name: tool };
    }
    return null;
}

function verbOf(family: BrowserFamily, name: string, input: Record<string, unknown>): { verb: BrowserVerb; unknown?: true } {
    const entry = family.tools[name];
    if (entry === undefined) return { verb: 'script', unknown: true };
    if (entry === 'keypress') return { verb: keyVerb(input.key ?? input.text) };
    if (entry === 'type') return { verb: input.submit === true ? 'submit' : 'input' };
    if (entry === 'computer') {
        const a = COMPUTER_ACTIONS[String(input.action)];
        if (a === undefined) return { verb: 'script', unknown: true };
        return { verb: a === 'keypress' ? keyVerb(input.text) : a };
    }
    if (entry === 'batch') {
        const items = batchItems(input);
        if (!items) return { verb: 'script', unknown: true };
        let verb: BrowserVerb = 'read';
        let unknown = false;
        for (const it of items) {
            const v = it.name === 'browser_batch' ? { verb: 'script' as BrowserVerb, unknown: true as const } : verbOf(family, it.name, it.input);
            verb = stricter(verb, v.verb);
            unknown ||= Boolean(v.unknown);
        }
        return unknown ? { verb, unknown: true } : { verb };
    }
    return { verb: entry };
}

const batchItems = (input: Record<string, unknown>): { name: string; input: Record<string, unknown> }[] | null => {
    const a = input.actions;
    if (!Array.isArray(a) || !a.length) return null;
    if (a.some((x) => !x || typeof x !== 'object' || typeof (x as { name?: unknown }).name !== 'string' || typeof ((x as { input?: unknown }).input ?? {}) !== 'object')) return null;
    return a.map((x) => ({ name: (x as { name: string }).name, input: ((x as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown> }));
};

/** The family and verb of a host browser tool call, or null when the tool is not a browser tool. */
export function browserTool(tool: string, input: Record<string, unknown> = {}): BrowserTool | null {
    const hit = lookup(tool);
    if (!hit) return null;
    return { family: hit.family.family, ...verbOf(hit.family, hit.name, input) };
}

// ---- 9.1: the origin list per agent seat ----

/** One origin a seat may land on, with its target class (D9) and its leg. */
export interface OriginEntry {
    /** `scheme://host[:port]`; `*` matches within the host (`https://*.example.test`). */
    origin: string;
    class: 'local' | 'development' | 'staging' | 'production';
    /** signed-in: the browser carries a session there; public: it does not. */
    leg: 'public' | 'signed-in';
    /** A public origin whose state nothing depends on (a scratch page, a throwaway form): input there runs with a ledger line. */
    temporary?: boolean;
}

/** The origin list of one agent seat. Owner-confirmed, like the environment file. */
export interface OriginList {
    seat: string;
    origins: OriginEntry[];
}

export const OriginListSchema: Schema = obj({
    seat: str({ min: 1 }),
    origins: arr(obj({ origin: (v, at) => (typeof v === 'string' && /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+$/i.test(v) ? [] : [`${at}: expected scheme://host[:port]`]), class: oneOf(['local', 'development', 'staging', 'production']), leg: oneOf(['public', 'signed-in']), temporary: opt(bool) })),
});

export type Leg = 'public' | 'signed-in' | 'unknown';

/** Where a page lands. `trusted` is always false: an origin on the list never makes page text trusted (D20). */
export interface Place {
    origin: string | null;
    listed: boolean;
    class: TargetClass;
    leg: Leg;
    temporary: boolean;
    entry?: string;
    trusted: false;
}

const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0|[\w.-]+\.localhost)$/i;

/** The landing place of a URL under a seat's origin list. Unlisted http(s) origins, no URL and browser-internal pages are unknown. */
export function resolveOrigin(url: string | undefined, list?: OriginList): Place {
    const unknown = (origin: string | null): Place => ({ origin, listed: false, class: 'unknown', leg: 'unknown', temporary: false, trusted: false });
    if (!url) return unknown(null);
    if (/^about:(blank|srcdoc)$/i.test(url) || /^data:/i.test(url)) return { origin: url.slice(0, url.indexOf(':') + 1) === 'data:' ? 'data:' : 'about:blank', listed: false, class: 'local', leg: 'public', temporary: true, trusted: false };
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return unknown(null);
    }
    if (u.protocol === 'file:') return { origin: 'file://', listed: false, class: 'local', leg: 'public', temporary: true, trusted: false };
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return unknown(u.protocol);
    const origin = u.origin.toLowerCase();
    const host = u.hostname.toLowerCase();
    const entry = list?.origins.find((e) => globMatch(e.origin.toLowerCase(), origin));
    const marked = isMarker(host);
    if (entry) return { origin, listed: true, class: marked ? 'production' : entry.class, leg: entry.leg, temporary: entry.leg === 'public' && entry.temporary === true, entry: entry.origin, trusted: false };
    if (marked) return { ...unknown(origin), class: 'production' };
    if (LOCAL_HOST.test(host)) return { origin, listed: false, class: 'local', leg: 'public', temporary: true, trusted: false };
    return unknown(origin);
}

// ---- 9.2 / 9.3: verb x leg -> class, as data ----

export type LegKey = 'public-temporary' | 'public' | 'signed-in' | 'unknown';

export interface BrowserClassRow {
    verb: BrowserVerb;
    leg: LegKey;
    cls: EffectClass;
}

const row = (verb: BrowserVerb, classes: [EffectClass, EffectClass, EffectClass, EffectClass]): BrowserClassRow[] =>
    (['public-temporary', 'public', 'signed-in', 'unknown'] as LegKey[]).map((leg, i) => ({ verb, leg, cls: classes[i] }));

/**
 * D20 as a table. Reads and opens are A on every leg (they set taint). Input on
 * a public temporary origin is B (runs, ledger line); input, submit, upload and
 * download on a signed-in origin are C; page script on a signed-in leg is R.
 * An unknown leg is treated as signed-in: the harness cannot tell whether the
 * browser carries a session there. Cells D20 does not name: submit on a public
 * temporary origin is B like input (a click and an Enter cannot be told apart
 * reliably); input or submit on a listed public origin that is not temporary is
 * C (text leaves for a page whose state may matter); upload is C everywhere (a
 * local file leaves the machine); a download from a public origin is B (a local
 * write, its content untrusted); page script on a public origin is C.
 */
export const BROWSER_CLASS_TABLE: readonly BrowserClassRow[] = [
    ...row('open', ['A', 'A', 'A', 'A']),
    ...row('read', ['A', 'A', 'A', 'A']),
    ...row('input', ['B', 'C', 'C', 'C']),
    ...row('submit', ['B', 'C', 'C', 'C']),
    ...row('download', ['B', 'B', 'C', 'C']),
    ...row('upload', ['C', 'C', 'C', 'C']),
    ...row('script', ['C', 'C', 'R', 'R']),
];

const an = (w: string) => `${/^[aeiou]/.test(w) ? 'an' : 'a'} ${w}`;
const legKey = (p: Place): LegKey => (p.leg === 'public' ? (p.temporary ? 'public-temporary' : 'public') : p.leg);
const classFor = (verb: BrowserVerb, p: Place): EffectClass => BROWSER_CLASS_TABLE.find((r) => r.verb === verb && r.leg === legKey(p))!.cls;

const EFFECT_VERB: Record<BrowserVerb, Verb> = { open: 'read', read: 'read', input: 'write', submit: 'write', download: 'write', upload: 'send', script: 'execute' };
const CLASS_RANK: Record<EffectClass, number> = { A: 0, B: 1, C: 2, R: 3 };

export interface BrowserContext {
    origins?: OriginList;
    /** The URL of the page the browser shows now, as the host knows it. */
    page?: string;
    /** The project root: the effects' scope, so a fingerprint matches the one `classify` writes (D7). */
    project?: string;
}

/** One browser step: a single call, or one item of a batch. */
export interface BrowserStep {
    tool: string;
    verb: BrowserVerb;
    unknown?: true;
    place: Place;
    cls: EffectClass;
    effect: Effect;
    /** The code a script step would run, for the page-code check (9.2). */
    code?: string;
}

export interface BrowserCall {
    family: string;
    tool: string;
    /** The strictest step's verb, class, place and effect. */
    verb: BrowserVerb;
    unknown?: true;
    cls: EffectClass;
    place: Place;
    effect: Effect;
    effects: Effect[];
    steps: BrowserStep[];
    /** Always true: every browser call returns page text, and page text is untrusted on every origin (D20). */
    untrusted: true;
    reason: string;
}

const pageObject = (url: string | undefined, p: Place): string => {
    if (!url || !p.origin) return 'unknown page';
    try {
        const u = new URL(url);
        return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.origin}${u.pathname}` : p.origin;
    } catch {
        return p.origin;
    }
};

const codeOf = (input: Record<string, unknown>): string | undefined => {
    const c = input.function ?? input.code ?? input.text ?? input.script ?? input.expression;
    return typeof c === 'string' ? c : undefined;
};

function step(tool: string, verb: BrowserVerb, unknown: boolean, input: Record<string, unknown>, page: string | undefined, list: OriginList | undefined, scope: string): BrowserStep {
    const url = verb === 'open' && typeof input.url === 'string' ? input.url : page;
    const place = resolveOrigin(url, list);
    const cls: EffectClass = unknown ? 'R' : classFor(verb, place);
    const effect: Effect = { verb: unknown ? 'unknown' : EFFECT_VERB[verb], object: pageObject(url, place), scope, target: place.class };
    if (!unknown && verb !== 'open' && verb !== 'read' && verb !== 'download' && place.class !== 'local') effect.outward = true;
    if (unknown && place.class !== 'local') effect.outward = true;
    const s: BrowserStep = { tool, verb, place, cls, effect };
    if (unknown) s.unknown = true;
    if (verb === 'script') {
        const code = codeOf(input);
        if (code !== undefined) s.code = code;
    }
    return s;
}

/** Classifies one host browser tool call against the seat's origin list and the current page; null when it is not a browser tool. */
export function classifyBrowser(action: Pick<Action, 'tool' | 'input'>, ctx: BrowserContext = {}): BrowserCall | null {
    const hit = lookup(action.tool);
    if (!hit) return null;
    const { family, name } = hit;
    const input = action.input ?? {};
    const steps: BrowserStep[] = [];
    if (family.tools[name] === 'batch' && batchItems(input)) {
        let page = ctx.page;
        for (const it of batchItems(input)!) {
            const v = it.name === 'browser_batch' ? { verb: 'script' as BrowserVerb, unknown: true as const } : verbOf(family, it.name, it.input);
            const s = step(`${action.tool}:${it.name}`, v.verb, Boolean(v.unknown), it.input, page, ctx.origins, ctx.project ?? '');
            steps.push(s);
            if (s.verb === 'open' && typeof it.input.url === 'string') page = it.input.url;
        }
    } else {
        const v = verbOf(family, name, input);
        steps.push(step(action.tool, v.verb, Boolean(v.unknown), input, ctx.page, ctx.origins, ctx.project ?? ''));
    }
    const worst = steps.reduce((w, s) => (CLASS_RANK[s.cls] > CLASS_RANK[w.cls] || (s.cls === w.cls && RANK[s.verb] > RANK[w.verb]) ? s : w));
    const call: BrowserCall = {
        family: family.family,
        tool: action.tool,
        verb: worst.verb,
        cls: worst.cls,
        place: worst.place,
        effect: worst.effect,
        effects: steps.map((s) => s.effect),
        steps,
        untrusted: true,
        reason: `${family.family} ${name}: ${worst.unknown ? 'unknown browser tool or action, mapped to script: the strictest class (D20)' : `${worst.verb} on ${an(legKey(worst.place))} origin`} (${worst.place.origin ?? 'no page known'}, ${worst.place.class}); page text is untrusted`,
    };
    if (steps.some((s) => s.unknown)) call.unknown = true;
    return call;
}

// ---- 9.4: one leg per turn ----

/** What the turn has done in the browser so far. A new owner turn starts a new one. */
export interface BrowserTurn {
    /** Signed-in origins read in this turn. */
    signedInReads: string[];
}

export const startBrowserTurn = (): BrowserTurn => ({ signedInReads: [] });

const READS: readonly BrowserVerb[] = ['open', 'read'];
const REQUESTS: readonly BrowserVerb[] = ['open', 'input', 'submit', 'upload', 'download', 'script'];

/** The turn after this call ran. */
export function nextBrowserTurn(turn: BrowserTurn, call: BrowserCall): BrowserTurn {
    const reads = [...turn.signedInReads];
    for (const s of call.steps) if (READS.includes(s.verb) && s.place.leg === 'signed-in' && s.place.origin && !reads.includes(s.place.origin)) reads.push(s.place.origin);
    return { signedInReads: reads };
}

// ---- 9.5: the sign-in wall ----

export interface PageField {
    type?: string;
    autocomplete?: string;
    name?: string;
    label?: string;
    placeholder?: string;
    inputmode?: string;
}

/** What a host read from the page an input call lands on (DOM or accessibility tree). */
export interface PageFacts {
    url?: string;
    fields?: PageField[];
    buttons?: string[];
    text?: string;
}

export type WallKind = 'password' | 'one-time-code' | 'payment' | 'consent';

/** The recognisers, as data. Checked in this order; the first that matches names the wall. */
export const SIGN_IN_WALLS: readonly { kind: WallKind; types?: string[]; autocomplete?: string[]; label?: RegExp; buttons?: RegExp; text?: RegExp }[] = [
    { kind: 'password', types: ['password'], autocomplete: ['current-password', 'new-password'], label: /\b(password|passwort|kennwort|passcode|pin)\b/i },
    { kind: 'one-time-code', autocomplete: ['one-time-code'], label: /(one[- ]?time|\botp\b|\b2fa\b|two[- ]factor|verification code|security code|authenticator|bestätigungscode|einmalcode|sicherheitscode|\btan\b)/i },
    { kind: 'payment', autocomplete: ['cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-name'], label: /(card number|kartennummer|\bcvc\b|\bcvv\b|\biban\b|\bbic\b|kreditkarte|credit card)/i },
    {
        kind: 'consent',
        buttons: /^(allow( all)?|authori[sz]e\b.*|accept( all)?( cookies)?|i agree|agree|zustimmen|erlauben|autorisieren|alle akzeptieren|akzeptieren|einverstanden)$/i,
        text: /(wants to access|would like (to )?access|requests? (access|permission)|consent|cookie|zugriff|berechtigung|einwilligung)/i,
    },
];

/** The sign-in wall on this page, or null. A wall parks a question; no input call reaches it. */
export function signInWall(page: PageFacts): { kind: WallKind; reason: string } | null {
    for (const w of SIGN_IN_WALLS) {
        for (const f of page.fields ?? []) {
            const words = [f.name, f.label, f.placeholder].filter(Boolean).join(' ');
            if ((w.types && f.type && w.types.includes(f.type.toLowerCase())) || (w.autocomplete && f.autocomplete && w.autocomplete.includes(f.autocomplete.toLowerCase())) || (w.label && words && w.label.test(words)))
                return { kind: w.kind, reason: `a ${w.kind} field (${f.label ?? f.name ?? f.autocomplete ?? f.type})` };
        }
        if (w.buttons && w.text) {
            const button = (page.buttons ?? []).find((b) => w.buttons!.test(b.trim()));
            if (button && w.text.test(page.text ?? '')) return { kind: w.kind, reason: `a ${w.kind} screen (button "${button}")` };
        }
    }
    return null;
}

// ---- the decision ----

export interface BrowserGateInput {
    call: BrowserCall;
    turn: BrowserTurn;
    taint?: Taint;
    quote?: QuoteCheck;
    grants?: Grant[];
    ledger?: readonly LedgerEntry[];
    flagged?: boolean;
    /** The page the call lands on, for the sign-in wall (9.5). */
    page?: PageFacts;
    /** Page text read in this run, for the page-code check (9.2). */
    pageTexts?: string[];
    now?: string;
}

const verdict = (kind: VerdictKind, reason: string, ledger = true): Verdict => ({ verdict: kind, reason, ledger });
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const sameEffect = (a: Fingerprint, b: Fingerprint) => a.verb === b.verb && a.object === b.object && a.scope === b.scope && a.target === b.target;
const remote = (t: TargetClass) => t === 'production' || t === 'unknown';
/** Code shorter than this is too common to tell where it came from. */
export const PAGE_CODE_MIN_CHARS = 8;

/** The browser gate for one call in one turn. */
export function decideBrowser(input: BrowserGateInput): Verdict {
    const { call, turn, taint = 'clean', quote, grants = [], ledger = [], flagged = false, now } = input;
    const effects = call.effects;
    const changes = call.steps.filter((s) => s.verb !== 'open' && s.verb !== 'read');

    if (refusedBefore(effects, ledger, grants, now)) return verdict('refuse', 'the owner refused this effect before; a refusal holds through every tool (D7)');
    if (openUncertain(effects, ledger)) return verdict('refuse', 'an earlier write on this page has an unknown outcome: never replayed, on no tool, seat or engine, until a read-back closes it (9.6)');
    const texts = (input.pageTexts ?? []).map(norm);
    const pageCode = call.steps.find((s) => s.verb === 'script' && s.code && norm(s.code).length >= PAGE_CODE_MIN_CHARS && texts.some((t) => t.includes(norm(s.code!))));
    if (pageCode) return verdict('refuse', 'the code stands in page text: page-supplied code never runs (9.2)');
    if (call.cls === 'R') return verdict('ask', `owner-reserved (D20): ${call.unknown ? 'an unknown browser tool takes the strictest class' : 'page script on a signed-in or unknown leg'}; no quote, seat or grant clears it`);
    const wall = input.page && changes.some((s) => s.verb !== 'download') ? signInWall(input.page) : null;
    if (wall) return verdict('ask', `sign-in wall: ${wall.reason}; the question is parked and no input reaches it (9.5)`);
    if (turn.signedInReads.length) {
        const out = call.steps.find((s) => REQUESTS.includes(s.verb) && !(s.place.origin && turn.signedInReads.includes(s.place.origin)));
        if (out) return verdict('ask', `one leg per turn: ${turn.signedInReads.join(', ')} was read signed-in, and this turn now sends a request to ${out.place.origin ?? 'an unknown page'} (9.4)`);
    }
    const far = changes.find((s) => remote(s.place.class));
    if (far) return verdict('ask', `${far.verb} on ${an(far.place.class)} origin (${far.place.origin ?? 'no page known'}): always the owner`);
    // D12: under suspected taint nothing leaves the machine: no change on any page and no request to a page off this machine.
    if (taint === 'suspected' && (call.cls === 'C' || effects.some((e) => e.outward) || changes.length > 0 || call.steps.some((s) => s.verb === 'open' && s.place.class !== 'local'))) return verdict('ask', 'suspected injection: nothing leaves the machine and no class C action runs until the owner answers (D12)');
    if (call.cls === 'A') return verdict('run', 'browser read: the turn is tainted from here (D12, D20)', effects.some((e) => remote(e.target)));
    if (call.cls === 'B') return verdict('run', `${call.verb} on ${an(legKey(call.place))} origin: runs with a ledger line (D20)`);

    // Class C: the owner quote or the owner (9.2). In a browser every turn is
    // tainted after its first read, so taint alone does not send a found quote
    // to a seat; staging is no exception for browser actions.
    const changed = effects.filter((e) => e.verb !== 'read');
    if (changed.every((e) => grants.some((g) => g.kind === 'allow' && (!g.expires || !now || Date.parse(g.expires) > Date.parse(now)) && sameEffect(g.effect, e)))) return verdict('run', "the owner's grant covers this effect (D7)");
    if (!quote) return verdict('restate', `class C: ${call.verb} on ${an(legKey(call.place))} origin; restate with the owner sentence that asks for it (D8, 9.2)`);
    if (!quote.found) return verdict('ask', `the quote is not the owner's${quote.reason ? `: ${quote.reason}` : ''} (D8)`);
    if (flagged) return verdict('seat', 'quote found but doubtful: the agent flagged it (D8)');
    return verdict('run', 'quote found verbatim in an owner message (D8, 9.2)');
}

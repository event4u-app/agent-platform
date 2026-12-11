export type VoiceLang = "de" | "en";

/*
 * Pattern syntax (compiled by grammar.ts, matched on normalised text):
 *   word word      literal words, any whitespace between them
 *   (a|b)          alternatives          [ x y]  optional part (write its leading space inside)
 *   x?             optional preceding group/char
 *   {name}         one or more words     {name:word}  one token     {name:rest}  everything left
 *   :              a colon with optional spaces around it
 * Umlauts are folded (ä=a, ö=o, ü=u, ß=s), so patterns are written normally.
 */
export interface CommandEntry {
  id: string;
  fields: Record<string, string | boolean | null>;
  maxWords?: number;
  de: string[];
  en: string[];
}

export const COMMANDS: CommandEntry[] = [
  {
    id: "status-running",
    fields: { kind: "status", scope: "running", session: null, callsModel: false },
    de: [
      "was lauft( gerade| denn| alles| aktuell)?",
      "was laufen( gerade| denn| alles)?",
      "was ist los",
      "wie ist der stand",
      "status",
      "gesamtstatus",
    ],
    en: [
      "what('s| is|s) running( right now| now| currently)?",
      "what('s| is|s) going on",
      "what('s| is|s) up",
      "what('s| is|s) the status",
      "status",
      "overall status",
    ],
  },
  {
    id: "status-waiting",
    fields: { kind: "status", scope: "waiting", session: null, callsModel: false },
    de: [
      "wer wartet( denn)?( auf mich)?",
      "wartet jemand( auf mich)?",
      "was wartet( denn)?( auf mich)?",
      "gibt es offene fragen",
      "habe ich offene fragen",
    ],
    en: [
      "who('s| is|s) waiting( for me)?",
      "is anyone waiting( for me)?",
      "anyone waiting( for me)?",
      "what('s| is|s) waiting for me",
      "are there (any )?open questions",
      "do i have (any )?open questions",
    ],
  },
  {
    id: "status-session",
    fields: { kind: "status", scope: "session", callsModel: false },
    maxWords: 8,
    de: [
      "status (von |der |vom |zu |fur )?{session}",
      "wie weit ist {session}",
      "was macht {session}",
      "wie steht es um {session}",
    ],
    en: [
      "status (of |for |on )?{session}",
      "how is {session} (doing|going)",
      "what is {session} doing",
      "what('s) {session} doing",
      "how far is {session}",
    ],
  },
  {
    id: "hush",
    fields: { kind: "hush" },
    de: [
      "stopp( bitte| jetzt)?",
      "stop( bitte| jetzt)?",
      "sei (jetzt |bitte )?(still|ruhig)",
      "ruhe",
      "halt( die klappe)?",
      "genug",
      "nicht mehr reden",
      "hor auf (zu reden|zu sprechen)",
    ],
    en: [
      "stop( now| please)?",
      "(be|keep) (quiet|silent)",
      "quiet( please)?",
      "silence",
      "shut up",
      "stop (talking|speaking)",
      "that's enough",
      "enough",
    ],
  },
  {
    id: "interrupt",
    fields: { kind: "interrupt", needsConfirm: true },
    maxWords: 8,
    de: [
      "(brich|breche|unterbrich|unterbreche) {session} ab",
      "(brich|breche|unterbrich|unterbreche) ab",
      "{session} abbrechen",
      "abbrechen",
      "sitzung abbrechen",
    ],
    en: [
      "(cancel|abort|interrupt|kill) {session}",
      "(cancel|abort|interrupt)",
    ],
  },
  {
    id: "start",
    fields: { kind: "start" },
    de: [
      "(starte|start|eroffne|offne) (eine |die |ne |eine neue |neue )?sitzung in {project}[ mit {agent:word}][:{prompt:rest}]",
    ],
    en: [
      "(start|open|begin) (a |the |a new |new )?session in {project}[ with {agent:word}][:{prompt:rest}]",
    ],
  },
  {
    id: "conversation-on",
    fields: { kind: "conversation", on: true },
    de: [
      "gesprachsmodus (an|ein|einschalten|aktivieren)",
      "(starte|aktiviere|schalte) (den )?gesprachsmodus( an| ein)?",
      "lass uns reden",
    ],
    en: [
      "conversation mode (on|start)",
      "(start|enable|activate) (the )?conversation( mode)?",
      "turn on (the )?conversation mode",
      "let's talk",
    ],
  },
  {
    id: "conversation-off",
    fields: { kind: "conversation", on: false },
    de: [
      "gesprachsmodus (aus|beenden|ausschalten|deaktivieren)",
      "(beende|deaktiviere|schalte) (den )?gesprachsmodus( aus)?",
    ],
    en: [
      "conversation mode (off|end|stop)",
      "(stop|end|disable|deactivate) (the )?conversation( mode)?",
      "turn off (the )?conversation mode",
    ],
  },
  {
    id: "unmute",
    fields: { kind: "mute", on: false },
    de: [
      "stumm aus",
      "stummschaltung (aufheben|beenden|aus)",
      "mikrofon an",
      "mikro an",
    ],
    en: ["unmute( the)?( mic| microphone)?", "mic on", "microphone on"],
  },
  {
    id: "mute",
    fields: { kind: "mute", on: true },
    de: ["stumm( schalten)?", "stummschalten", "mikrofon aus", "mikro aus"],
    en: ["mute( the)?( mic| microphone)?", "mic off", "microphone off"],
  },
  {
    id: "later",
    fields: { kind: "later" },
    de: [
      "spater( bitte)?",
      "frag (mich )?spater( nochmal| noch mal| wieder)?",
      "erinnere mich spater",
    ],
    en: ["later", "ask me later", "remind me later", "ask again later"],
  },
  {
    // 2.6: text for another running session. The colon is required, so a sentence that only starts with
    // "sag"/"tell" stays dictation; refusals are matched first, and an "allow" in the text is only a message.
    // No bare "an X:" / "to X:": ordinary dictation such as "to do: buy milk" would be taken for a send.
    id: "send",
    fields: { kind: "send" },
    de: ["(sag|sage|schreib|schreibe|schick|schicke) {session}:{text:rest}"],
    en: ["(tell|message|send to|write to) {session}:{text:rest}"],
  },
];

export interface RefusalEntry {
  category: "approval" | "mode" | "model" | "account";
  anchored: boolean;
  maxWords: number;
  patterns: string[];
}

const APPROVE_FILLER = "((ja|ok|okay|yes|bitte|please) )*";

/**
 * Allow once, and nothing else (3.7, OQ-V3): no "always", no "everything", no
 * extra word. Anything wider falls through to the approval refusal below. The
 * grammar only names the intent; whether it may apply, and to which approval,
 * is the conversation's decision (the voice settings, the announcement heard).
 */
export const APPROVE_ONCE: string[] = [
  "((ja|ok|okay) )*(einmal )?(erlaube|erlauben|genehmige|genehmigen)( das| es| die anfrage| die aktion)?( einmal)?",
  "((yes|ok|okay) )*(once )?(allow|approve)( it| that| this| the request| the action)?( once)?",
];

export const REFUSALS: RefusalEntry[] = [
  {
    category: "approval",
    anchored: true,
    maxWords: 8,
    patterns: [
      `${APPROVE_FILLER}(immer |dauerhaft |einmal )?(erlaube|erlauben|erlaubt|genehmige|genehmigen|bestatige|bestatigen|freigeben|gib frei|zulassen|lass es zu)( das| es| alles| die anfrage| die aktion)?( immer| dauerhaft| einmal)?`,
      `${APPROVE_FILLER}(always |permanently |once )?(allow|approve|accept|grant|permit)( it| that| this| everything| all| the request| the action)?( always| permanently| once)?`,
    ],
  },
  {
    category: "mode",
    anchored: false,
    maxWords: 8,
    patterns: [
      "plan( |-)?mode",
      "plan( |-)?modus",
      "bypass( permissions| berechtigungen)?",
      "(accept|akzeptiere) edits",
      "(auto|automatik)( |-)?(mode|modus)",
      "(wechsel|wechsle|wechseln|andere|aendere|setze|schalte|stell|stelle) {x} modus",
      "(wechsel|wechsle|wechseln) (in |zum |den )?modus",
      "(switch|change|set|turn) {x} mode",
      "(switch|change) mode",
    ],
  },
  {
    category: "model",
    anchored: false,
    maxWords: 8,
    patterns: [
      "(wechsel|wechsle|wechseln|andere|aendere|setze|nimm|nutze|benutze|stell|stelle) {x} modell",
      "(wechsel|wechsle|wechseln|nimm|nutze|benutze) (zu |auf |das )?(opus|sonnet|haiku|fable|gpt|gemini)",
      "(switch|change|set|use|go) {x} model",
      "(switch|change|go) to (opus|sonnet|haiku|fable|gpt|gemini)",
    ],
  },
  {
    category: "account",
    anchored: false,
    maxWords: 8,
    patterns: [
      "(wechsel|wechsle|wechseln|andere|aendere|setze|nimm|nutze|benutze|stell|stelle) [{x} ](account|konto)",
      "(switch|change|set|use|go) [{x} ]account",
      "(log|sign) (me )?(out|in)( of| to)? [{x} ]account",
    ],
  },
];

export const NEGATIONS = [
  "nicht", "kein", "keine", "keinen", "keiner", "keinem", "nie", "niemals", "nix", "nichts",
  "don't", "dont", "doesn't", "didn't", "do not", "does not", "not", "never", "no way",
  "won't", "wont", "can't", "cant", "shouldn't", "without",
];

export const FILLER_WORDS = ["bitte", "please"];

export const REFUSAL_REASON: Record<RefusalEntry["category"], string> = {
  approval: "Always allowing, or allowing everything, is never done by voice. Approve it on the screen or with the key.",
  mode: "The mode is never changed by voice. Change it on the screen.",
  model: "The model is never changed by voice. Change it on the screen.",
  account: "The account is never changed by voice. Change it on the screen.",
};

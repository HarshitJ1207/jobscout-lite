// Shrink a job description before sending it to Jev: drop boilerplate (benefits, EEO, about-us, pay ranges),
// keep responsibilities and requirements, cap the size, and rescue visa/remote/years lines from the cut parts.
import { stripHtml } from "./adapters/common.js";

const BODY_CHARS = 3000; // requirements/responsibilities after boilerplate is cut (~750 tokens)
const EXTRA_CHARS = 500; // plus visa/remote/years lines rescued from cut sections

// Headings that start a boilerplate section (dropped until the next non-boilerplate heading).
const BOILER_HEAD = new RegExp("^(?:#+\\s*)?(?:benefits|perks|what we offer|why join|why you.ll love|our benefits|compensation|pay|salary|" +
  "total rewards|equal (?:employment )?opportunit|eeo|diversity|inclusion|accommodation|privacy|" +
  "about us|who we are|our (?:mission|values|culture|story)|life at|working at|" +
  "about (?!the (?:team|role|job|position|opportunity|work)\\b|you\\b|this (?:role|team|job))[\\w.&'\\- ]{2,40}$|" +
  "how we work|our commitment|additional information|application process|interview process|disclosures?|" +
  "u\\.s\\. (?:pay|salary)|pay transparency|recruitment fraud|beware of)", "i");
// Headings that (re)start a section we keep.
const KEEP_HEAD = new RegExp("respons|what you.ll do|what you will do|the role|the job|role|you will|requirement|" +
  "qualif|what you.ll need|what we.re looking|you have|you bring|skills|experience|" +
  "nice to have|preferred|bonus|about the team|the team|tech stack|location|" +
  "visa|relocation|remote|who you are|what you|in this role|day to day", "i");
// Individual lines that are boilerplate wherever they appear.
const BOILER_LINE = new RegExp("equal opportunity|regardless of (?:race|age|gender)|sexual orientation|" +
  "reasonable accommodation|veteran status|genetic information|protected (?:class|characteristic)|" +
  "base (?:salary|pay) range|salary range|pay range|\\$\\d{2,3},?\\d{3}|^#LI-|privacy (?:notice|policy)|" +
  "e-?verify|background check|recruiting agencies|unsolicited resumes|fraudulent", "i");
const RESCUE = /visa|sponsor|relocat|work authori[sz]|right to work|citizen|clearance|remote|time ?zone|located in|based in|resid/i;
const YEARS = /\d\+?\s*(?:years|yrs)/i;

const isHeading = (line) => line.length < 70 && !/[.;,]$/.test(line) && line.split(/\s+/).filter(Boolean).length <= 9;
const rstripColon = (s) => s.replace(/:+$/, "");

export function trimDescription(desc, bodyChars = BODY_CHARS, extraChars = EXTRA_CHARS) {
  const text = stripHtml(desc);
  if (!text) return "";
  let kept = [], cut = [], skipping = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (isHeading(rstripColon(line))) {
      const h = rstripColon(line);
      if (BOILER_HEAD.test(h) && !KEEP_HEAD.test(h)) { skipping = true; continue; }
      if (KEEP_HEAD.test(h)) skipping = false; // only a real role heading ends a skipped section
    }
    if (skipping || BOILER_LINE.test(line)) { cut.push(line); continue; }
    kept.push(line);
  }
  // A long unheaded intro before the first role heading is usually company marketing: keep only its start.
  const first = kept.findIndex((ln) => isHeading(rstripColon(ln)) && KEEP_HEAD.test(ln));
  if (first > 0) {
    const intro = kept.slice(0, first).join("\n");
    if (intro.length > 600) {
      const head = intro.slice(0, 400);
      const sp = head.lastIndexOf(" ");
      kept = [(sp >= 0 ? head.slice(0, sp) : head) + " [...]", ...kept.slice(first)];
    }
  }
  let body = kept.join("\n");
  if (!body.trim()) { body = text; cut = []; } // trimming was too aggressive: fall back to the raw text
  let overflow = "";
  if (body.length > bodyChars) {
    let pos = body.lastIndexOf("\n", bodyChars - 1);
    pos = pos > bodyChars * 0.7 ? pos : bodyChars;
    overflow = body.slice(pos);
    body = body.slice(0, pos);
  }
  const picks = [], seen = new Set();
  let n = 0;
  for (const [src, pat] of [[overflow, null], [cut.join("\n"), RESCUE]]) {
    for (let sent of src.split(/(?<=[.!?])\s+|\n/)) {
      sent = sent.trim();
      if (!(sent.length > 15 && sent.length < 300) || seen.has(sent) || BOILER_LINE.test(sent)) continue;
      if ((pat || RESCUE).test(sent) || (pat === null && YEARS.test(sent))) {
        if (n + sent.length > extraChars) continue;
        picks.push(sent);
        seen.add(sent);
        n += sent.length;
      }
    }
  }
  return body + (overflow ? " [...]" : "") + (picks.length ? "\nKey lines: " + picks.join(" | ") : "");
}

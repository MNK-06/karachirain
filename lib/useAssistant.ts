"use client";
import { useEffect, useMemo, useRef, useState } from "react";

/** Turns what is written into what should be heard. */
export const spoken = (t: string) => t
  .replace(/Rs ([\d.,]+)( crore| lakh)?/g, (_, n: string, u?: string) => `${n.replace(/,/g, "")}${u ?? ""} rupees`)
  .replace(/(\d),(?=\d{3})/g, "$1").replace(/(\d) m\b/g, "$1 metres").replace(/(\d) km\b/g, "$1 kilometres").replace(/(\d) mm\b/g, "$1 millimetres")
  .replace(/-e-/gi, " e ").replace(/\bnala(s?)\b/gi, "naala$1");

function pickVoice() {
  const all = speechSynthesis.getVoices().filter(v => v.lang.startsWith("en"));
  const score = (v: SpeechSynthesisVoice) => (v.localService ? 4 : 0) + (/natural/i.test(v.name) ? 3 : 0) + (/en[-_](IN|GB)/.test(v.lang) ? 1 : 0); // a voice on this computer works without internet
  return all.sort((a, b) => score(b) - score(a))[0];
}

/** The talking AI assistant. It says short lines about what is on screen, one after another, using the browser's own voice.
 * The words come from the numbers in the flood model. Stop keeps it silent until it is turned on again. */
export function useAssistant() {
  const [on, setOn] = useState(true); const [line, setLine] = useState(""); const [talking, setTalking] = useState(false);
  const api = useMemo(() => {
    let active = true, queue: string[] = [], last: string[] = [], turn = 0, timer: ReturnType<typeof setTimeout> | undefined; let hold: SpeechSynthesisUtterance | null = null;
    const can = () => typeof speechSynthesis !== "undefined";
    const silence = () => { turn++; clearTimeout(timer); hold = null; if (can()) speechSynthesis.cancel(); setTalking(false); };
    const next = () => {
      const me = ++turn; clearTimeout(timer); const text = queue.shift(); if (!text || !active) { hold = null; setTalking(false); return; }
      setLine(text); setTalking(true);
      const go = () => { if (me === turn) next(); }, read = () => { timer = setTimeout(go, 1200 + text.length * 55); }; // no sound possible: leave the words up long enough to read
      const voice = can() ? pickVoice() : undefined; if (!voice) return read();
      const u = hold = new SpeechSynthesisUtterance(spoken(text)); u.voice = voice; u.lang = voice.lang; u.rate = 1.03; u.onend = go; u.onerror = () => { if (me === turn) read(); };
      timer = setTimeout(() => { if (me === turn && can() && speechSynthesis.speaking) speechSynthesis.cancel(); go(); }, 6000 + text.length * 130); // never hang on a voice that does not finish
      speechSynthesis.speak(u);
    };
    return {
      /** Drops whatever is being said and says this. */
      say: (...lines: string[]) => { last = lines; if (!active) return; silence(); queue = [...lines]; timer = setTimeout(next, 80); },
      /** Says this after the current line. */
      then: (...lines: string[]) => { last = [...last, ...lines].slice(-4); if (!active) return; const idle = !hold && !queue.length; queue.push(...lines); if (idle) { clearTimeout(timer); timer = setTimeout(next, 80); } },
      again: () => { if (!active) return; silence(); queue = [...last]; timer = setTimeout(next, 80); },
      stop: () => { active = false; queue = []; silence(); setOn(false); try { localStorage.setItem("assistant", "off"); } catch {} },
      start: () => { active = true; setOn(true); try { localStorage.removeItem("assistant"); } catch {} silence(); queue = last.length ? [...last] : []; timer = setTimeout(next, 80); },
      load: () => { try { if (localStorage.getItem("assistant") === "off") { active = false; setOn(false); } } catch {} if (can()) speechSynthesis.getVoices(); },
      end: () => { queue = []; silence(); },
    };
  }, []);
  const once = useRef(false);
  useEffect(() => { if (!once.current) { once.current = true; api.load(); } const bye = () => api.end(); addEventListener("pagehide", bye); return () => { removeEventListener("pagehide", bye); api.end(); }; }, [api]);
  return { ...api, on, line, talking };
}

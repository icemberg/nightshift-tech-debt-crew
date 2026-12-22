/** The style of the page. The page allows exactly this text, by its hash, and no other style. */
export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: #ffffff; --card: #f5f5f5; --text: #1c1c1c; --muted: #5f5f5f; --line: #dddddd;
  --link: #1d4ed8; --ok: #1a7f37; --warn: #8a5a00; --bad: #b91c26; --info: #2563eb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #151515; --card: #1f1f1f; --text: #ededed; --muted: #a8a8a8; --line: #3a3a3a;
    --link: #8ab0f7; --ok: #3fb950; --warn: #d9a32c; --bad: #ff7b72; --info: #6ea0ff;
  }
}
html { background: var(--bg); color: var(--text); }
body { margin: 0; font: 15px/1.6 system-ui, sans-serif; overflow-wrap: anywhere; }
main { max-width: 1000px; margin: 0 auto; padding: 32px 24px 56px; }
h1 { margin: 0 0 12px; font-size: clamp(26px, 4.4vw, 40px); line-height: 1.12; letter-spacing: -0.02em; text-wrap: balance; }
h2 { margin: 0 0 14px; font-size: 21px; line-height: 1.25; }
h3 { margin: 0 0 6px; font-size: 16px; }
p { margin: 0 0 12px; }
a { color: var(--link); text-underline-offset: 2px; }
header { padding-bottom: 20px; margin-bottom: 32px; border-bottom: 1px solid var(--line); }
section { margin-bottom: 40px; }
ul { list-style: none; margin: 0; padding: 0; }
li { padding: 8px 0; border-bottom: 1px solid var(--line); }
li:last-child { border-bottom: 0; }
details { padding: 0 14px; border: 1px solid var(--line); border-radius: 10px; margin-bottom: 8px; }
summary { padding: 10px 0; font-weight: 600; cursor: pointer; }
.over { margin-bottom: 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--info); }
.small { font-size: 13px; color: var(--muted); }
.card { padding: 16px 18px; border-radius: 12px; background: var(--card); margin-bottom: 14px; }
.badge { display: inline-block; padding: 0 8px; border: 1px solid currentColor; border-radius: 999px; font-size: 12px; font-weight: 600; }
.numbers { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 10px; margin: 0 0 12px; }
.numbers div { padding: 12px; border-radius: 12px; background: var(--card); }
.numbers dt { font-size: 13px; color: var(--muted); }
.numbers dd { margin: 0; font-size: 20px; font-weight: 700; white-space: nowrap; }
.ok { color: var(--ok); } .warn { color: var(--warn); } .bad { color: var(--bad); }
.night { padding: 0 6px; }
svg { display: block; overflow: visible; font: 11px system-ui, sans-serif; }
text { fill: var(--muted); }
text.bad { fill: var(--bad); } text.warn { fill: var(--warn); }
.grid { stroke: var(--line); }
.mark { stroke: var(--bad); stroke-dasharray: 3 3; }
.shade { fill: var(--muted); fill-opacity: 0.2; }
.round { fill: var(--info); } .round.lost { fill: var(--bad); }
.bar { fill: var(--muted); stroke: var(--muted); stroke-width: 2px; }
.bar.ready { fill: var(--ok); stroke: var(--ok); }
.bar.human { fill: var(--bad); stroke: var(--bad); }
footer { padding-top: 16px; border-top: 1px solid var(--line); }
@media (max-width: 560px) {
  main { padding: 20px 16px 40px; }
  .numbers { grid-template-columns: 1fr 1fr; }
}
`;

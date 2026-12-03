// node --test site/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const STYLE = fs.readFileSync(path.join(__dirname, "../style.css"), "utf8");
const V2 = fs.readFileSync(path.join(__dirname, "../v2.css"), "utf8");
const ROOT_VARS = Object.fromEntries(
  [...STYLE.slice(STYLE.indexOf(":root"), STYLE.indexOf("}", STYLE.indexOf(":root"))).matchAll(/--([\w-]+):\s*([^;]+);/g)]
    .map((m) => [m[1], m[2].trim().toLowerCase()]));
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

test("設計稿的顏色變數：名稱和數值都和 style.css 一致（含新加的 --chip）", () => {
  // Figma「FX Alert 介面設計」的 variables（get_variable_defs，2026-12-03）
  const FIGMA = {
    text: "#1c2430", muted: "#5b6676", green: "#1d6b3a", surface: "#ffffff", blue: "#2f5fb3",
    "blue-bg": "#e8effa", border: "#dde2e8", chip: "#eef0f3", bg: "#f6f7f9",
    orange: "#a14a00", "orange-bg": "#fff0e0", red: "#9b1c1c",
  };
  for (const [name, value] of Object.entries(FIGMA)) assert.equal(ROOT_VARS[name], value, `--${name}`);
});

test("v2.css 不寫死顏色，只用 style.css 有定義的變數", () => {
  const css = noComments(V2);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  for (const m of css.matchAll(/var\(--([\w-]+)\)/g)) assert.ok(m[1] in ROOT_VARS, `--${m[1]} 沒有定義`);
});

test("漲跌一律灰色：漲跌相關的規則只能用 --muted，不能出現紅、綠、橘", () => {
  const css = noComments(V2);
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, sel]) => /change|spark/.test(sel));
  assert.ok(rules.length >= 2);
  for (const [, sel, body] of rules) {
    assert.doesNotMatch(body, /--(red|green|orange|amber)/, sel.trim());
    if (/\bcolor:/.test(body)) assert.match(body, /color:\s*var\(--muted\)/, sel.trim());
  }
});

test("新版的規則都在 .v2 底下（舊版不受影響），版面切換只靠 html[data-layout]", () => {
  // 手機版（PR 4）的 @media 只是外層：拆掉外層再檢查裡面的每一條規則
  const css = noComments(V2).replace(/@media[^{]+\{/g, "");
  for (const [, sel] of css.matchAll(/([^{}]+)\{[^}]*\}/g)) {
    for (const part of sel.split(",").map((s) => s.trim())) {
      assert.match(part, /^(\.v2|html\[data-layout="v2"\]|html:not\(\[data-layout="v2"\]\))/, part);
    }
  }
});

test("不載入外部字型、不放寬 CSP", () => {
  assert.doesNotMatch(V2, /@import|@font-face|url\(/);
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const csp = html.match(/Content-Security-Policy"\s+content="([^"]+)"/)[1];
  // 和新版面之前完全相同：任何放寬（外部字型、外部圖片、unsafe-eval…）都要先討論
  assert.equal(csp, "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self' https://*.supabase.co http://127.0.0.1:54321; " +
    "base-uri 'self'; form-action 'self'");
});

test("斷點只用 max-width（桌機為主，手機版往下覆蓋），而且只有兩個：900px、640px", () => {
  const medias = [...noComments(V2).matchAll(/@media([^{]+)\{/g)].map((m) => m[1].trim());
  assert.ok(medias.length > 0);
  for (const m of medias) assert.match(m, /^\(max-width: (900|640)px\)$/, m);
});

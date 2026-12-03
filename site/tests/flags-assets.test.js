// node --test site/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const DIR = path.join(__dirname, "../flags");
const ROOT = path.join(__dirname, "../..");
// 幣別清單以 Python 的 currencies.py 為準（網站和寄信用同一份）
const CODES = [...fs.readFileSync(path.join(ROOT, "src/fx_alert/currencies.py"), "utf8")
  .matchAll(/Currency\("([A-Z]{3})"/g)].map((m) => m[1]);

test("每個幣別都有國旗，沒有多餘的檔案", () => {
  assert.equal(CODES.length, 18);
  const svgs = fs.readdirSync(DIR).filter((f) => f.endsWith(".svg")).map((f) => f.replace(".svg", "")).sort();
  assert.deepEqual(svgs, [...CODES].sort());
});

test("國旗是方形 SVG，沒有 script、事件屬性、外部連結或內嵌圖片", () => {
  for (const code of CODES) {
    const svg = fs.readFileSync(path.join(DIR, `${code}.svg`), "utf8");
    assert.match(svg, /^<svg [^>]*viewBox="0 0 512 512"/, code);
    assert.doesNotMatch(svg, /<script|<foreignObject|<image|\son[a-z]+=|javascript:/i, code);
    assert.doesNotMatch(svg, /href="(?!#)/, `${code}：只能參照檔案內的 #id`);
    assert.ok(svg.length < 4096, `${code} 太大`);
  }
});

test("授權：MIT LICENSE 跟著國旗一起放，README 寫明來源、版本和幣別對照", () => {
  const license = fs.readFileSync(path.join(DIR, "LICENSE"), "utf8");
  assert.match(license, /The MIT License/);
  assert.match(license, /Copyright \(c\) 2013 Panayiotis Lipiridis/);
  const readme = fs.readFileSync(path.join(DIR, "README.md"), "utf8");
  assert.match(readme, /flag-icons\]\(https:\/\/github\.com\/lipis\/flag-icons\) 7\.6\.0/);
  assert.match(readme, /歐元用歐盟旗/);
  for (const code of CODES) assert.match(readme, new RegExp(`\\| ${code} \\|`), code);
});

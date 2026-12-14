---
name: write-doc
description: 寫一份給使用者看的文件（設計、流程、wireframe、prototype、研究報告、比較）時使用：放哪裡、檔頭、手機優先的排版、圖表怎麼畫。來自 atrium 的 write-doc，改成 pi-atrium 用的版本。
---

A document is one file the user opens on a phone or a computer. Write it so it reads well on both.

## Where and in what

- Language: the user's (Traditional Chinese unless they write otherwise). Code, paths and names stay as they are.
- A design, a flow, a wireframe, a prototype, research: one self-contained **.html** file. Plain notes may be **.md**.
- Put it in `.pi-task/docs/` of the folder you work in (a requirement's worktree, or a task's folder). It stays out of git there. Only when the user asks for it in the repository, write it in the project's docs/ folder instead (then it is a change like any other: through the worker, in the worktree).
- The owner and the reviewer may write only under `.pi-task/`: that is where their documents go.
- A short file name in English, lowercase with dashes: checkout-flow.html, cart-research-2026-12.html. Write over the same file when you revise it; do not make -v2 copies.
- Then give its absolute path in your report (SUMMARY.md, REVIEW.md, req_update's note or your answer), with one line on what it is and whether something waits on the user reading it.

## The head of every page

```html
<!DOCTYPE html>
<html lang="zh-Hant-TW">  <!-- or "en": the user's language -->
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>結帳流程</title>                       <!-- what the list shows: say what it is -->
<meta name="atrium:kind" content="flow">      <!-- flow | wireframe | prototype | report | design | other -->
<meta name="atrium:tags" content="結帳, 手機">  <!-- 1 to 4 words to find it by -->
<style>…</style>
</head>
```

A Markdown file starts with the same in front matter:

```
---
title: 購物車研究
kind: report
tags: [購物車, 轉換率]
---
```

## Responsive: phone first

- Lay it out for a 390 px wide phone first, then widen it with `@media (min-width: 720px)`. Nothing scrolls sideways at 390 px except a wide table or code, inside its own `overflow-x: auto` box.
- No fixed width over 360 px. Use `max-width: 860px; margin: 0 auto; padding: 16px` for the body of text, `%`, `fr`, `minmax()` and `clamp()` for the rest.
- Text: `font: 16px/1.6 system-ui, -apple-system, "PingFang TC", "Noto Sans TC", sans-serif`; headings with `clamp()`. Never under 13 px.
- Cards and side-by-side parts: `display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr))`, so they stack on a phone.
- Anything to press: at least 44 × 44 px.
- Pictures and SVG: `max-width: 100%; height: auto`, SVG with a `viewBox` and no fixed width.
- Both themes: colours as CSS variables, with `@media (prefers-color-scheme: dark)` giving the dark ones. Contrast at least 4.5 : 1 for text.
- Look at it at 390 px and at 1280 px before you share it (a headless browser screenshot when you have one; else read the CSS for fixed widths).

## Diagrams

- A flow or an architecture of up to about 12 steps: draw it in HTML and CSS: boxes in a grid or flex, arrows as borders or a small inline SVG. On a phone it runs top to bottom; from 720 px it may run left to right. This needs nothing from the internet and draws at once.
- A drawing of its own (a state chart, a map of screens): inline `<svg viewBox="…">` written by hand, with text in `<text>` so it stays sharp; give long labels two lines rather than a tiny font.
- A larger graph, a sequence diagram, a gantt: Mermaid, pinned, loaded from the web: `<script type="module">import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs"; mermaid.initialize({ startOnLoad: true, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default" });</script>` and `<pre class="mermaid">…</pre>`. Wrap it in an `overflow-x: auto` box. Say in a line under it what it shows, for when it does not load (offline).
- Every diagram has a title and, under it, one or two sentences on what to take from it.

## What the page may not do

The user may open it anywhere, in a viewer that blocks scripts or offline: no forms that send anywhere, no logins, no reading cookies or storage. Scripts and styles from the web load; keep them few and pinned to a version.

## How to write it

- Conclusion first: what the reader should know or decide, in the first screen.
- Short sections with headings; lists over long paragraphs; tables only where things are compared.
- Say what is assumed and what is not known yet.

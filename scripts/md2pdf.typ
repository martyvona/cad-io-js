// The PDF style for our Markdown documents, compiled by scripts/md2pdf.sh with Typst. The Markdown is rendered by
// cmarker (CommonMark, GitHub-style heading anchors), its LaTeX math by mitex, its ```mermaid blocks by merman: no
// pandoc, LaTeX or browser (CLAUDE.md). The document's `#` heading is its title and `##` headings its
// numbered sections. The PDF-only and Markdown-only parts are cmarker's comments:
//   <!--raw-typst ...-->  Typst code, run only here (the title page's #outline() and #pagebreak());
//   <!--typst-begin-exclude--> ... <!--typst-end-exclude-->  left out here (the Markdown's short contents list).
// Images from an `icons/` directory are drawn inline, a line high (below).
// Input: `md`, the document's path from the repository root, starting with '/'.

#import "@preview/cmarker:0.1.10"
#import "@preview/mitex:0.2.7": mitex
#import "@preview/merman:0.5.0": mermaid

#let md = sys.inputs.at("md")
#let dir = md.split("/").slice(0, -1).join("/") + "/"

// Paragraphs 4.5 in wide, about 75 characters of the body font (45-75 is the usual range for reading, 66 its
// middle); code blocks, diagrams and tables `wide`, out into the margins to 7 in.
#let wide-by = 1.25in
#let wide(body) = pad(x: -wide-by, body)
#set page(paper: "us-letter", margin: (x: 0.75in + wide-by, y: 0.75in), numbering: "1")
#set text(font: "Libertinus Serif", size: 10.5pt)
#set par(justify: true)
#set heading(numbering: "1.1")
#show title: set align(center)
#show outline.entry.where(level: 1): set block(above: 1em)
// Code lines up to 120 characters fit a wide block less its insets (DejaVu Sans Mono's advance is 0.602 em).
#show raw: set text(font: "DejaVu Sans Mono")
#show raw.where(block: true): set text(size: 6.8pt)
// Long identifiers (SNAKE_CASE entity names) may break after an underscore. (GitHub never breaks inside code, so
// tables break the longest ones themselves, as code spans joined by <br>.)
#show raw.where(block: false): it => { show "_": "_" + sym.zws; it }
#show table: set text(size: 9.5pt)
#show table: set par(justify: false)
#show table: it => wide(it)
// Code blocks shaded; ```mermaid blocks drawn as diagrams, at their natural size scaled down to a wide block's width
// and at most 14 cm tall, labelled in the document's font (merman measures text with fixed estimates, not the font).
#let diagram(source, ..args) = mermaid(source, typography: (font: ("Libertinus Serif",), size: 10.5pt), ..args)
#show raw.where(block: true): it => if it.lang == "mermaid" {
  wide(layout(size => {
    let natural = measure(diagram(it.text))
    let k = calc.min(1, size.width / natural.width, 14cm / natural.height)
    align(center, diagram(it.text, width: natural.width * k))
  }))
} else {
  wide(block(fill: luma(245), inset: 6pt, radius: 2pt, width: 100%, it))
}

// Images from an `icons/` directory are glyphs in the text (the geometry icons in packages/cad-brep/icons/), a line
// high on the baseline; others blocks, as cmarker places them. Typst reads no URLs: an image at this repository's
// GitHub URL (raw or blob, any branch; package READMEs link so for npm) is read from the working tree.
#let repo-url = regex("^https://(raw\\.githubusercontent\\.com/ncotb/kerne|github\\.com/ncotb/kerne/(blob|raw))/[^/]+/")
#let picture(path, ..args) = {
  let local = path.replace(repo-url, "/")
  let file = if local.starts-with("/") { local } else { dir + local }
  if path.contains("icons/") { box(baseline: 15%, image(file, height: 1.1em, ..args)) } else { image(file, ..args) }
}
#cmarker.render(read(md), math: mitex, h1-level: 0, scope: (image: picture))

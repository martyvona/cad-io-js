// One Mermaid diagram as an SVG file's text, which scripts/diagrams.ts reads with `typst query` (merman's own SVG,
// its labels SVG text, which browsers and Typst's image() both draw; Typst's own SVG output would wrap it as a nested
// image, whose text Typst then doesn't draw). Labelled in Libertinus Serif as the PDFs are (a serif elsewhere), on
// white (legible on dark pages too). Labels wrap at 400 px, not Mermaid's 200, so a node keeps the lines its `<br/>`s
// give it. Input: `src`, the diagram's Mermaid source.
#import "@preview/merman:0.5.0": mermaid-svg
#metadata(mermaid-svg(sys.inputs.at("src"), typography: (font: ("Libertinus Serif", "serif"), size: 10.5pt),
  background: "white", site-config: (htmlLabels: false, flowchart: (wrappingWidth: 400, htmlLabels: false))))
  <svg>

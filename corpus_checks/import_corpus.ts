// Phase 2 step 3: import every corpus file into the scene model; check each scene structurally (cad-scene's
// validate), check that it agrees with the semantic layer (a component per product, an occurrence per placed
// occurrence, every B-rep part's model valid by validateBrep's errors and holding something), and tally what the
// scenes hold. Imports with importStep's defaults, so its models are the healed ones (most of the time is healing).
// Several files at once (runner.ts), each child importing and healing in its own process; the log as from one process
// but for the time, the sum of the files' imports. Usage: node corpus_checks/import_corpus.ts [file-list.txt]
// [model checks: all | none, default all; anything else, such as the size a round passes every check, is all]
import fs from 'node:fs';
import { rowCount, validateBrep } from '../packages/cad-brep/src/index.ts';
import { instances, partInstances, validate } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, shortName as short } from './corpus.ts';
import { addInto, type FileCheck, importProgress, runFiles } from './runner.ts';
import { hostLine } from '../scripts/host.ts';

/** A file's tallies, or the run's (addInto); `problems` each a count and its first example, in file order. */
const fresh = () => ({ t: { files: 0, components: 0, leafProducts: 0, rootParts: 0, parts: 0, partInstances: 0,
  hidden: 0, materials: 0, faceMaterialParts: 0, faceMaterials: 0, componentMaterials: 0, overrides: 0, layers: 0,
  external: 0, modelBytes: 0, time: 0 }, problems: new Map<string, { n: number; ex: string }>() });
type Result = ReturnType<typeof fresh>;
let checkModels = true;

/** A file's result into the run's: the counts summed, each problem's first example kept. */
function merge(all: Result, r: Result): void {
  addInto(all.t, r.t);
  for (const [k, v] of r.problems) {
    const a = all.problems.get(k);
    if (a) a.n += v.n;
    else all.problems.set(k, { ...v });
  }
}

// (Meshes nothing: a child per thread but one, as memory allows; LMP1's import alone takes about 3.8 GiB.)
export const check: FileCheck<undefined, Result> = {
  inProcess: true,
  childMemory: 5 * 2 ** 30,
  async setup({ args }) {
    checkModels = args[1] !== 'none';
  },
  async file(path, _job, ctx) {
    const R = fresh(), t = R.t;
    const note = (k: string, ex: string, n = 1) => { const p = R.problems.get(k); if (p) p.n += n;
      else R.problems.set(k, { n, ex }); };
    const name = short(path);
    const start = performance.now();
    const { scene, semantics } = await importStep(fs.readFileSync(path), importProgress(ctx));
    t.time += performance.now() - start;
    t.files++;
    for (const p of validate(scene)) note(`invalid scene: ${p.replace(/\d+/g, 'N')}`, name);
    // Products: the components, and the leaf products placed as part references (each once, by its sources).
    // Occurrences: the components' children and their placed products (a root's placement is no NAUO).
    const placedProducts = [...scene.components.flatMap((c) => c.parts), ...scene.rootParts ?? []].flatMap((r) =>
      r.product ? [JSON.stringify(r.product.sources)] : []);
    const leafPlacements = scene.components.reduce((n, c) => n + c.parts.filter((r) => r.product).length, 0);
    t.leafProducts += new Set(placedProducts).size;
    t.rootParts += scene.rootParts?.length ?? 0;
    if (scene.components.length + new Set(placedProducts).size !== semantics.structure.products.length) note(
      'components and placed products != products', name);
    const occurrences = scene.components.reduce((n, c) => n + c.children.length, 0) + leafPlacements;
    if (occurrences !== semantics.structure.occurrences.length) note('occurrences != semantic occurrences', name);
    t.components += scene.components.length;
    t.parts += scene.parts.length;
    t.materials += scene.materials.length;
    t.overrides += scene.overrides.length;
    t.layers += scene.layers.length;
    t.external += scene.components.filter((c) => c.external).length;
    t.componentMaterials += scene.components.filter((c) => c.material !== undefined).length;
    for (const p of scene.parts) {
      if (p.faceMaterials?.length) { t.faceMaterialParts++; t.faceMaterials += p.faceMaterials.length; }
      if (p.brep && checkModels) {
        const m = p.brep.model;
        t.modelBytes += m.buffer.byteLength;
        if (!rowCount(m, 'item')) note('a model with no items', `${name} #${p.sources[0]?.id}`);
        if (validateBrep(m).some((x) => x.severity === 'error')) note('a model with errors (validateBrep)',
          `${name} #${p.sources[0]?.id}`);
      }
      if (!p.origin.every(Number.isFinite)) note('non-finite origin', `${name} #${p.sources[0]?.id}`);
    }
    for (const pi of partInstances(scene)) { t.partInstances++; if (!pi.visible) t.hidden++; }
    if ([...instances(scene)].length === 0 && scene.components.length) note('no instances', name);
    for (const d of scene.diagnostics) if (
      d.message.startsWith('representation without a length unit') || d.message.startsWith('context-dependent')) note(
      `diagnostic: ${d.message}`, `${name} #${d.source?.id}`);
    return R;
  },
};

if (import.meta.main) {
  console.log(await hostLine());
  checkModels = process.argv[3] !== 'none';
  const all = fresh();
  await runFiles(import.meta.url, check, corpusFiles(process.argv[2]).map((f) => ({ path: f, job: undefined })),
    process.argv.slice(2), (f, out) => {
      if ('error' in out) process.stderr.write(`${short(f)}: failed: ${out.error}\n`);
      else merge(all, out.result);
    });
  const { t, problems } = all;
  console.log(`${t.files} files imported in ${(t.time / 1000).toFixed(1)} s: ${t.components} components (and `
    + `${t.leafProducts} leaf products placed as parts, ${t.rootParts} root parts), ${t.parts} `
    + `parts, ${t.partInstances} part instances (${t.hidden} hidden)`);
  console.log(`${t.materials} materials; ${t.componentMaterials} component materials; ${t.faceMaterialParts} parts `
    + `with per-face materials (${t.faceMaterials} faces); ${t.overrides} instance overrides; ${t.layers} layers; `
    + `${t.external} external components`);
  if (checkModels) console.log(`models: ${(t.modelBytes / 1e6).toFixed(1)} MB`);
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(String(v.n).padStart(7), k,
    ' e.g.', v.ex);
}

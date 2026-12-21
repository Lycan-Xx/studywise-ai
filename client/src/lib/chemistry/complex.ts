/**
 * Reads coordination complexes out of module text and works out what can be
 * drawn. Everything here is rule-based: anything not understood is skipped.
 */
export type Geometry = 'octahedral' | 'tetrahedral' | 'square planar' | 'linear';

export interface Ligand {
  name: string;
  denticity: number;
  charge: number;
}

export interface Complex {
  label: string;
  metal: string;
  ligands: Ligand[];
  charge: number;
  oxidation: number;
  coordination: number;
  geometry: Geometry;
}

/** symbol → [atomic number, group] */
const METALS: Record<string, [number, number]> = {
  Sc: [21, 3], Ti: [22, 4], V: [23, 5], Cr: [24, 6], Mn: [25, 7], Fe: [26, 8], Co: [27, 9], Ni: [28, 10], Cu: [29, 11], Zn: [30, 12],
  Mo: [42, 6], Ru: [44, 8], Rh: [45, 9], Pd: [46, 10], Ag: [47, 11], Cd: [48, 12], W: [74, 6], Pt: [78, 10], Au: [79, 11], Hg: [80, 12],
};

/** formula → [denticity, charge] */
const LIGANDS: Record<string, [number, number]> = {
  CH3COO: [1, -1], C2O4: [2, -2], H2O: [1, 0], NH3: [1, 0], NH2: [1, -1], NO2: [1, -1], SCN: [1, -1], SO4: [1, -2], CO3: [1, -2],
  bipy: [2, 0], phen: [2, 0], acac: [2, -1], en: [2, 0], ox: [2, -2], CN: [1, -1], CO: [1, 0], NO: [1, 0], OH: [1, -1],
  Cl: [1, -1], Br: [1, -1], F: [1, -1], I: [1, -1], H: [1, -1],
};
// Longest first, so NO2 isn't read as NO, or SCN as S
const NAMES = Object.keys(LIGANDS).sort((a, b) => b.length - a.length);

/** Strip LaTeX dressing: $\ce{[Co(NH_3)_6]^{3+}}$ → [Co(NH3)6]^3+ */
const plain = (s: string) => s.replace(/\\(?:ce|text|mathrm)\b/g, '').replace(/[$_{}\s]/g, '');

function readLigands(body: string): Ligand[] | null {
  const out: Ligand[] = [];
  let rest = body;
  while (rest) {
    const bracket = rest.startsWith('(');
    const start = bracket ? 1 : 0;
    const name = NAMES.find((n) => rest.startsWith(n, start) && (!bracket || rest[start + n.length] === ')'));
    if (!name) return null;
    rest = rest.slice(start + name.length + (bracket ? 1 : 0));
    const count = /^\d+/.exec(rest)?.[0] ?? '';
    rest = rest.slice(count.length);
    const [denticity, charge] = LIGANDS[name];
    for (let i = 0; i < Number(count || 1); i++) out.push({ name, denticity, charge });
    if (out.length > 8) return null;
  }
  return out;
}

const COUNTER: Record<string, number> = { K: 1, Na: 1, NH4: 1, Cl: -1, Br: -1, I: -1, NO3: -1, SO4: -2 };

/** The complex's charge from the ions written beside it: K3[…] → -3, […]Cl3 → +3 */
function fromCounterIons(before: string, after: string): number {
  const cation = /(NH4|\(NH4\)|K|Na)(\d*)$/.exec(before);
  if (cation) return -COUNTER[cation[1].replace(/[()]/g, '')] * Number(cation[2] || 1);
  const anion = /^\(?(NO3|SO4|Cl|Br|I)\)?(\d*)/.exec(after);
  if (anion) return -COUNTER[anion[1]] * Number(anion[2] || 1);
  return 0;
}

function geometryFor(metal: string, oxidation: number, cn: number, ligands: Ligand[]): Geometry | null {
  if (cn === 6) return 'octahedral';
  if (cn === 2) return 'linear';
  if (cn !== 4) return null;
  const d8 = (oxidation === 2 && (metal === 'Pt' || metal === 'Pd')) || (oxidation === 3 && metal === 'Au');
  const flatNickel = metal === 'Ni' && oxidation === 2 && ligands.every((l) => l.name === 'CN');
  const flatCopper = metal === 'Cu' && oxidation === 2 && ligands.every((l) => l.name === 'NH3' || l.name === 'H2O');
  return d8 || flatNickel || flatCopper ? 'square planar' : 'tetrahedral';
}

export function findComplexes(text: string): Complex[] {
  const source = plain(text);
  const found = new Map<string, Complex>();
  const pattern = /\[([A-Z][a-z]?)((?:\([A-Za-z0-9]+\)\d*|[A-Za-z0-9])+)\](?:\^?(\d*)([+\-−]))?/g;
  for (const m of source.matchAll(pattern)) {
    const [whole, metal, body, size, sign] = m;
    if (!METALS[metal]) continue;
    const ligands = readLigands(body);
    if (!ligands?.length) continue;
    let coordination = ligands.reduce((n, l) => n + l.denticity, 0);
    // Carbonate and sulfate can bind once or twice; five donors means twice
    if (coordination === 5) {
      const either = ligands.find((l) => l.name === 'CO3' || l.name === 'SO4');
      if (either) {
        either.denticity = 2;
        coordination = 6;
      }
    }
    const charge = sign
      ? Number(size || 1) * (sign === '+' ? 1 : -1)
      : fromCounterIons(source.slice(Math.max(0, m.index - 7), m.index), source.slice(m.index + whole.length, m.index + whole.length + 7));
    const oxidation = charge - ligands.reduce((n, l) => n + l.charge, 0);
    if (oxidation < 0 || oxidation > 7) continue;
    const geometry = geometryFor(metal, oxidation, coordination, ligands);
    if (!geometry) continue;
    const label = `[${metal}${body}]${charge ? `^${Math.abs(charge) > 1 ? Math.abs(charge) : ''}${charge > 0 ? '+' : '-'}` : ''}`;
    found.set(label, { label, metal, ligands, charge, oxidation, coordination, geometry });
  }
  return [...found.values()];
}

/** 3d occupancy of a first-row ion by Hund's rule; null for other rows */
export function dOrbitals(metal: string, oxidation: number): { d: number; boxes: number[] } | null {
  const [z, group] = METALS[metal] ?? [0, 0];
  if (z < 21 || z > 30 || oxidation < 1) return null;
  const d = group - oxidation;
  if (d < 0 || d > 10) return null;
  return { d, boxes: [0, 1, 2, 3, 4].map((i) => (d > i ? 1 : 0) + (d > i + 5 ? 1 : 0)) };
}

export type Vec = [number, number, number];

const SITES: Record<Geometry, Vec[]> = {
  // axial pair first, then round the square
  octahedral: [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]],
  'square planar': [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]],
  tetrahedral: [[0.58, 0.58, 0.58], [-0.58, -0.58, 0.58], [-0.58, 0.58, -0.58], [0.58, -0.58, -0.58]],
  linear: [[1, 0, 0], [-1, 0, 0]],
};

export interface Arrangement {
  name: string;
  sites: Array<{ at: Vec; ligand: string }>;
  /** Pairs of site indexes joined by one bidentate ligand */
  chelates: Array<[number, number]>;
}

/** The drawable arrangements: both isomers where the formula allows two */
export function arrangements(c: Complex): Arrangement[] {
  const at = SITES[c.geometry];
  const mono = c.ligands.filter((l) => l.denticity === 1).map((l) => l.name);
  const bi = c.ligands.filter((l) => l.denticity === 2).map((l) => l.name);
  const build = (name: string, order: number[], chelatePairs: Array<[number, number]> = []): Arrangement => {
    const sites: Arrangement['sites'] = [];
    const chelates: Array<[number, number]> = [];
    bi.forEach((ligand, i) => {
      const [a, b] = chelatePairs[i];
      chelates.push([sites.length, sites.length + 1]);
      sites.push({ at: at[a], ligand }, { at: at[b], ligand });
    });
    mono.forEach((ligand, i) => sites.push({ at: at[order[i]], ligand }));
    return { name, sites, chelates };
  };

  // Count of the less common of two monodentate ligands, and put it first
  const counts = new Map<string, number>();
  mono.forEach((l) => counts.set(l, (counts.get(l) ?? 0) + 1));
  mono.sort((a, b) => counts.get(a)! - counts.get(b)! || a.localeCompare(b));
  const rare = counts.size === 2 ? Math.min(...counts.values()) : 0;

  if (bi.length) {
    // Every pair must be neighbouring corners, never opposite ones
    const all: Array<[number, number]> = [[0, 2], [3, 1], [4, 5]];
    if (c.geometry !== 'octahedral') return [build(c.geometry, [0, 1, 2, 3], [[0, 1], [2, 3]])];
    if (bi.length === 3) return [build('one mirror form', [], all), build('the other mirror form', [], [[0, 4], [3, 1], [2, 5]])];
    if (bi.length === 2) return [build('cis', [1, 5], [[0, 2], [3, 4]]), build('trans', [0, 1], [[2, 3], [4, 5]])];
    return [build('arrangement', [1, 3, 4, 5], [[0, 2]])];
  }
  if (c.geometry === 'octahedral' && rare === 2) return [build('trans', [0, 1, 2, 3, 4, 5]), build('cis', [2, 3, 0, 1, 4, 5])];
  if (c.geometry === 'octahedral' && rare === 3) return [build('fac', [0, 2, 3, 1, 4, 5]), build('mer', [0, 1, 2, 3, 4, 5])];
  if (c.geometry === 'square planar' && rare === 2) return [build('trans', [0, 2, 1, 3]), build('cis', [0, 1, 2, 3])];
  return [build(c.geometry, [0, 1, 2, 3, 4, 5])];
}

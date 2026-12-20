// Histogram-based gradient boosted decision trees for multiclass classification
// (softmax loss, Newton leaf values). Compact implementation with no native dependencies.
import { makeRng, quantile } from "../util.ts";
import { softmax } from "./logistic.ts";

export interface TreeNode {
  leaf: boolean;
  value: number; // leaf value
  feat: number;
  bin: number; // split: left if binned value <= bin
  left: TreeNode | null;
  right: TreeNode | null;
}

export interface GBDTParams {
  nTrees: number;
  maxDepth: number;
  lr: number;
  minLeaf: number;
  lambda: number;
  bins: number;
  subsample: number;
}

export const DEFAULT_GBDT_PARAMS: GBDTParams = {
  nTrees: 120,
  maxDepth: 3,
  lr: 0.06,
  minLeaf: 25,
  lambda: 2,
  bins: 32,
  subsample: 0.8,
};

export interface GBDTArtifact {
  K: number;
  init: number[];
  trees: TreeNode[][]; // [round][class]
  lr: number;
  edges: number[][]; // per feature: split thresholds
  featureNames: string[];
  importance: number[];
}

function leafNode(value: number): TreeNode {
  return { leaf: true, value, feat: -1, bin: -1, left: null, right: null };
}

function makeEdges(X: number[][], featureNames: string[], bins: number): number[][] {
  const d = X[0]?.length ?? 0;
  const edges: number[][] = [];
  const n = X.length;
  for (let f = 0; f < d; f++) {
    if (n <= 200) {
      const vals = X.map((r) => r[f]).sort((a, b) => a - b);
      const uniq = [...new Set(vals)];
      edges.push(uniq.slice(0, Math.max(0, bins - 1)));
    } else {
      const col = X.map((r) => r[f]).sort((a, b) => a - b);
      const e: number[] = [];
      for (let b = 1; b < bins; b++) {
        const q = quantile(col, b / bins);
        if (e.length === 0 || q > e[e.length - 1] + 1e-12) e.push(q);
      }
      edges.push(e);
    }
  }
  return edges;
}

function applyEdges(x: number[], edges: number[][]): Int16Array {
  const out = new Int16Array(x.length);
  for (let f = 0; f < x.length; f++) {
    const e = edges[f];
    let b = 0;
    while (b < e.length && x[f] > e[b]) b++;
    out[f] = b;
  }
  return out;
}

function buildTree(
  bins: Int16Array[],
  g: Float64Array,
  h: Float64Array,
  indices: number[],
  depth: number,
  params: GBDTParams,
  nbins: number[],
  importance: number[],
): TreeNode {
  let G = 0;
  let H = 0;
  for (const i of indices) {
    G += g[i];
    H += h[i];
  }
  const leafValue = -G / (H + params.lambda);
  if (depth >= params.maxDepth || indices.length < 2 * params.minLeaf) return leafNode(leafValue);

  const d = bins[0].length;
  let bestGain = 0;
  let bestFeat = -1;
  let bestBin = -1;
  const parentScore = (G * G) / (H + params.lambda);
  for (let f = 0; f < d; f++) {
    const nb = nbins[f];
    if (nb <= 1) continue;
    const gb = new Float64Array(nb);
    const hb = new Float64Array(nb);
    const cb = new Int32Array(nb);
    for (const i of indices) {
      const b = bins[i][f];
      gb[b] += g[i];
      hb[b] += h[i];
      cb[b] += 1;
    }
    let gl = 0;
    let hl = 0;
    let cl = 0;
    for (let b = 0; b < nb - 1; b++) {
      gl += gb[b];
      hl += hb[b];
      cl += cb[b];
      const cr = indices.length - cl;
      if (cl < params.minLeaf || cr < params.minLeaf) continue;
      const gr = G - gl;
      const hr = H - hl;
      const gain = (gl * gl) / (hl + params.lambda) + (gr * gr) / (hr + params.lambda) - parentScore;
      if (gain > bestGain + 1e-12) {
        bestGain = gain;
        bestFeat = f;
        bestBin = b;
      }
    }
  }
  if (bestFeat < 0) return leafNode(leafValue);
  importance[bestFeat] += bestGain;
  const left: number[] = [];
  const right: number[] = [];
  for (const i of indices) {
    if (bins[i][bestFeat] <= bestBin) left.push(i);
    else right.push(i);
  }
  return {
    leaf: false,
    value: leafValue,
    feat: bestFeat,
    bin: bestBin,
    left: buildTree(bins, g, h, left, depth + 1, params, nbins, importance),
    right: buildTree(bins, g, h, right, depth + 1, params, nbins, importance),
  };
}

function treeValue(node: TreeNode, binned: Int16Array): number {
  let cur = node;
  while (!cur.leaf) {
    cur = (binned[cur.feat] <= cur.bin ? cur.left : cur.right) as TreeNode;
  }
  return cur.value;
}

export function fitGBDT(
  X: number[][],
  y: number[],
  params: GBDTParams,
  seed = 1,
  featureNames: string[] = [],
  K = 3,
): GBDTArtifact {
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const rng = makeRng(seed);
  const edges = makeEdges(X, featureNames, params.bins);
  const nbins = edges.map((e) => e.length + 1);
  const bins: Int16Array[] = X.map((x) => applyEdges(x, edges));

  // Initial logits from class priors
  const counts = new Array<number>(K).fill(0);
  for (const yi of y) counts[yi] += 1;
  const init = counts.map((c) => Math.log(Math.max(1e-6, c / n)));

  const F: number[][] = Array.from({ length: n }, () => init.slice());
  const trees: TreeNode[][] = [];
  const importance = new Array<number>(d).fill(0);

  for (let round = 0; round < params.nTrees; round++) {
    const p: number[][] = new Array(n);
    for (let i = 0; i < n; i++) p[i] = softmax(F[i]);
    const roundTrees: TreeNode[] = [];
    // Row subsample shared across classes in a round
    let indices: number[] = [];
    if (params.subsample < 1) {
      for (let i = 0; i < n; i++) if (rng() < params.subsample) indices.push(i);
      if (indices.length < 2 * params.minLeaf) indices = Array.from({ length: n }, (_, i) => i);
    } else {
      indices = Array.from({ length: n }, (_, i) => i);
    }
    for (let k = 0; k < K; k++) {
      const g = new Float64Array(n);
      const h = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        g[i] = p[i][k] - (y[i] === k ? 1 : 0);
        h[i] = Math.max(p[i][k] * (1 - p[i][k]), 1e-6);
      }
      const tree = buildTree(bins, g, h, indices, 0, params, nbins, importance);
      roundTrees.push(tree);
      for (let i = 0; i < n; i++) {
        F[i][k] += params.lr * treeValue(tree, bins[i]);
      }
    }
    trees.push(roundTrees);
  }
  const totalImp = importance.reduce((a, b) => a + b, 0) || 1;
  return {
    K,
    init,
    trees,
    lr: params.lr,
    edges,
    featureNames,
    importance: importance.map((v) => v / totalImp),
  };
}

export function gbdtLogits(art: GBDTArtifact, x: number[]): number[] {
  const binned = new Int16Array(x.length);
  for (let f = 0; f < x.length; f++) {
    const e = art.edges[f];
    let b = 0;
    while (b < e.length && x[f] > e[b]) b++;
    binned[f] = b;
  }
  const out = art.init.slice();
  for (const round of art.trees) {
    for (let k = 0; k < art.K; k++) out[k] += art.lr * treeValue(round[k], binned);
  }
  return out;
}

export function gbdtProba(art: GBDTArtifact, x: number[]): number[] {
  return softmax(gbdtLogits(art, x));
}

// Bagged ensemble: bootstrap resamples improve robustness and give member disagreement.
export function fitBaggedGBDT(
  X: number[][],
  y: number[],
  params: GBDTParams,
  bags: number,
  seed: number,
  featureNames: string[],
): { bags: GBDTArtifact[]; importance: number[] } {
  const n = X.length;
  const rng = makeRng(seed + 999);
  const arts: GBDTArtifact[] = [];
  const imp = new Array<number>(X[0]?.length ?? 0).fill(0);
  for (let b = 0; b < bags; b++) {
    const idx: number[] = [];
    for (let i = 0; i < n; i++) idx.push(Math.floor(rng() * n));
    const Xb = idx.map((i) => X[i]);
    const yb = idx.map((i) => y[i]);
    const art = fitGBDT(Xb, yb, params, seed + b * 7919, featureNames);
    arts.push(art);
    for (let f = 0; f < imp.length; f++) imp[f] += art.importance[f] / bags;
  }
  return { bags: arts, importance: imp };
}

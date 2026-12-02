// SPDX-License-Identifier: GPL-3.0-or-later
//
// std::sort exactly as GNU libstdc++ implements it (introsort: median of
// three, unguarded partition, heap sort past the depth limit, then the final
// insertion sort). The C++ engine sorts its PD-array confirmations with
// std::sort, which is NOT stable: equal elements may come out in any order,
// and libstdc++'s order is what this reproduces (Array.prototype.sort is
// stable, so it would differ on ties once more than 16 elements are sorted).
// Checked against g++ in parity/run-parity.ts.

type Less<T> = (a: T, b: T) => boolean;

const S_THRESHOLD = 16; // _S_threshold

// std::__lg: floor(log2(n)) for n > 0.
function lg(n: number): number {
  return 31 - Math.clz32(n);
}

function iterSwap<T>(v: T[], i: number, j: number): void {
  const t = v[i];
  v[i] = v[j];
  v[j] = t;
}

/** Sorts v in place with 'less', in libstdc++'s std::sort order. */
export function stdSort<T>(v: T[], less: Less<T>): void {
  const n = v.length;
  if (n === 0) return;
  introsortLoop(v, 0, n, lg(n) * 2, less);
  finalInsertionSort(v, 0, n, less);
}

function introsortLoop<T>(v: T[], first: number, last: number, depthLimit: number, less: Less<T>): void {
  while (last - first > S_THRESHOLD) {
    if (depthLimit === 0) {
      partialSort(v, first, last, last, less);
      return;
    }
    --depthLimit;
    const cut = unguardedPartitionPivot(v, first, last, less);
    introsortLoop(v, cut, last, depthLimit, less);
    last = cut;
  }
}

function unguardedPartitionPivot<T>(v: T[], first: number, last: number, less: Less<T>): number {
  const mid = first + Math.trunc((last - first) / 2);
  moveMedianToFirst(v, first, first + 1, mid, last - 1, less);
  return unguardedPartition(v, first + 1, last, first, less);
}

function moveMedianToFirst<T>(v: T[], result: number, a: number, b: number, c: number, less: Less<T>): void {
  if (less(v[a], v[b])) {
    if (less(v[b], v[c])) iterSwap(v, result, b);
    else if (less(v[a], v[c])) iterSwap(v, result, c);
    else iterSwap(v, result, a);
  } else if (less(v[a], v[c])) iterSwap(v, result, a);
  else if (less(v[b], v[c])) iterSwap(v, result, c);
  else iterSwap(v, result, b);
}

function unguardedPartition<T>(v: T[], first: number, last: number, pivot: number, less: Less<T>): number {
  for (;;) {
    while (less(v[first], v[pivot])) ++first;
    --last;
    while (less(v[pivot], v[last])) --last;
    if (!(first < last)) return first;
    iterSwap(v, first, last);
    ++first;
  }
}

function finalInsertionSort<T>(v: T[], first: number, last: number, less: Less<T>): void {
  if (last - first > S_THRESHOLD) {
    insertionSort(v, first, first + S_THRESHOLD, less);
    for (let i = first + S_THRESHOLD; i !== last; ++i) unguardedLinearInsert(v, i, less);
  } else {
    insertionSort(v, first, last, less);
  }
}

function insertionSort<T>(v: T[], first: number, last: number, less: Less<T>): void {
  if (first === last) return;
  for (let i = first + 1; i !== last; ++i) {
    if (less(v[i], v[first])) {
      const val = v[i];
      for (let k = i; k > first; --k) v[k] = v[k - 1]; // move_backward(first, i, i + 1)
      v[first] = val;
    } else {
      unguardedLinearInsert(v, i, less);
    }
  }
}

function unguardedLinearInsert<T>(v: T[], last: number, less: Less<T>): void {
  const val = v[last];
  let next = last - 1;
  while (less(val, v[next])) {
    v[last] = v[next];
    last = next;
    --next;
  }
  v[last] = val;
}

// std::__partial_sort(first, middle, last): heap select, then sort the heap.
function partialSort<T>(v: T[], first: number, middle: number, last: number, less: Less<T>): void {
  makeHeap(v, first, middle, less);
  for (let i = middle; i < last; ++i) {
    if (less(v[i], v[first])) popHeap(v, first, middle, i, less);
  }
  while (middle - first > 1) {
    --middle;
    popHeap(v, first, middle, middle, less);
  }
}

function makeHeap<T>(v: T[], first: number, last: number, less: Less<T>): void {
  if (last - first < 2) return;
  const len = last - first;
  let parent = Math.trunc((len - 2) / 2);
  for (;;) {
    const value = v[first + parent];
    adjustHeap(v, first, parent, len, value, less);
    if (parent === 0) return;
    parent--;
  }
}

function adjustHeap<T>(v: T[], first: number, holeIndex: number, len: number, value: T, less: Less<T>): void {
  const topIndex = holeIndex;
  let secondChild = holeIndex;
  while (secondChild < Math.trunc((len - 1) / 2)) {
    secondChild = 2 * (secondChild + 1);
    if (less(v[first + secondChild], v[first + (secondChild - 1)])) secondChild--;
    v[first + holeIndex] = v[first + secondChild];
    holeIndex = secondChild;
  }
  if ((len & 1) === 0 && secondChild === Math.trunc((len - 2) / 2)) {
    secondChild = 2 * (secondChild + 1);
    v[first + holeIndex] = v[first + (secondChild - 1)];
    holeIndex = secondChild - 1;
  }
  // std::__push_heap
  let parent = Math.trunc((holeIndex - 1) / 2);
  while (holeIndex > topIndex && less(v[first + parent], value)) {
    v[first + holeIndex] = v[first + parent];
    holeIndex = parent;
    parent = Math.trunc((holeIndex - 1) / 2);
  }
  v[first + holeIndex] = value;
}

function popHeap<T>(v: T[], first: number, last: number, result: number, less: Less<T>): void {
  const value = v[result];
  v[result] = v[first];
  adjustHeap(v, first, 0, last - first, value, less);
}

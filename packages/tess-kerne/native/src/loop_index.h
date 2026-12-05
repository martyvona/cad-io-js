// LoopIndex: a face's loops' segments by their boxes in (u, v), for searches that must find what a scan over every
// segment finds (edges.cpp's repairs); TouchPairs: repairTouches' pairs over it. Internal to tess-kerne.
#pragma once

#include <cad_geom/vec.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_map>
#include <vector>

#include "tess_kerne/edges.h"

namespace tesskerne {

/** LoopIndex: the most segments in a leaf of its tree, and the moves after which the tree is built again. */
constexpr size_t kIndexLeaf = 8, kIndexRebuild = 64;

/**
 * A face's loops' segments (each loop's point j to j + 1, cyclically, every loop's) by their boxes in (u, v), for
 * searches that must give what a scan over every segment would: any(b, f) calls f on every segment whose box as it
 * is now may meet b, so an exact test that fails where the boxes are apart (segmentsMeet, a crossing by orient2d) finds
 * what the scan finds. A tree of boxes, each node split at the median of its segments' centres along the direction they
 * spread most (a uniform grid sized by the segments failed where they lie along a few long runs, as a thread face's
 * long edges in (u, v): most of them shared a few cells); a moved segment's new box kept in a list beside it until
 * kIndexRebuild have moved, then the tree built again from the boxes as they are. Points move only through move, so
 * none moves unseen; the loops must keep their sizes while it lives. The (u, v) are the loops' own, unwrapped: a
 * periodic search queries each period's copy. Not for concurrent or nested queries (a query's f mustn't query).
 */
class LoopIndex {
public:
  struct Box {
    double u0, u1, v0, v1;
  };
  static Box box(cadgeom::Vec2 a, cadgeom::Vec2 b) {
    return {std::min(a.x, b.x), std::max(a.x, b.x), std::min(a.y, b.y), std::max(a.y, b.y)};
  }
  static Box box(cadgeom::Vec2 a, cadgeom::Vec2 b, cadgeom::Vec2 c) {
    return {std::min({a.x, b.x, c.x}), std::max({a.x, b.x, c.x}), std::min({a.y, b.y, c.y}),
      std::max({a.y, b.y, c.y})};
  }

  explicit LoopIndex(std::vector<std::vector<BoundaryPoint>>& loops) : loops(loops) {
    base.assign(loops.size() + 1, 0);
    for (size_t l = 0; l < loops.size(); l++) base[l + 1] = base[l] + loops[l].size();
    stamp.assign(base.back(), 0);
    build();
  }

  /** f(loop, j) -> bool on every segment whose box may meet b (some more than once, in no set order), until one is
   * true: then true. */
  template <class F>
  bool any(const Box& b, F&& f) const {
    auto at = [&](size_t p) {
      const int l = loopOf(p);
      return f(l, p - base[l]);
    };
    if (!finite(b)) {
      for (size_t p = 0; p < base.back(); p++)
        if (at(p)) return true;
      return false;
    }
    if (!nodes.empty()) {
      std::vector<uint32_t>& stack = work;
      stack.assign(1, 0);
      while (!stack.empty()) {
        const Node& N = nodes[stack.back()];
        stack.pop_back(), examined++;
        if (!meets(N.box, b)) continue;
        if (N.count) {
          examined += N.count;
          for (uint32_t q = N.first; q < N.first + N.count; q++)
            if (meets(items[q].box, b) && at(items[q].p)) return true;
        } else stack.push_back(N.first), stack.push_back(N.first + 1);
      }
    }
    examined += apart.size() + added.size();
    for (size_t p : apart)
      if (at(p)) return true;
    for (const Item& x : added)
      if ((!finite(x.box) || meets(x.box, b)) && at(x.p)) return true;
    return false;
  }

  /** f(loop, j) on every segment whose box may meet b, each once, in no set order. */
  template <class F>
  void forEach(const Box& b, F&& f) const {
    if (++epoch == 0) std::fill(stamp.begin(), stamp.end(), 0), epoch = 1;
    any(b, [&](int l, size_t j) {
      uint32_t& s = stamp[base[l] + j];
      if (s != epoch) s = epoch, f(l, j);
      return false;
    });
  }

  /** Point j of loop l moved to uv. */
  void move(int l, size_t j, cadgeom::Vec2 uv) {
    loops[l][j].uv = uv;
    const size_t k = loops[l].size();
    for (size_t p : {base[l] + j, base[l] + (j + k - 1) % k}) added.push_back({boxOf(p), p});
    moves++;
    if (added.size() > 2 * kIndexRebuild) build();
  }

  /** Point j of loop L (one of the index's loops) moved to uv. */
  void move(const std::vector<BoundaryPoint>& L, size_t j, cadgeom::Vec2 uv) {
    move(static_cast<int>(&L - loops.data()), j, uv);
  }

  /** The moves made so far. */
  uint64_t version() const { return moves; }

  /** The tree's nodes and the segments' boxes the queries have looked at so far: what the index's pruning saves. */
  uint64_t cost() const { return examined; }

private:
  struct Item {
    Box box;
    size_t p;
  };
  struct Node {
    Box box;
    uint32_t first, count;  // a leaf: items[first] .. items[first + count]; else (count 0) children first, first + 1
  };
  static bool finite(const Box& b) {
    return std::isfinite(b.u0) && std::isfinite(b.u1) && std::isfinite(b.v0) && std::isfinite(b.v1);
  }
  static bool meets(const Box& x, const Box& y) {
    return x.u0 <= y.u1 && y.u0 <= x.u1 && x.v0 <= y.v1 && y.v0 <= x.v1;
  }
  int loopOf(size_t p) const {
    return static_cast<int>(std::upper_bound(base.begin(), base.end(), p) - base.begin()) - 1;
  }
  Box boxOf(size_t p) const {
    const int l = loopOf(p);
    const std::vector<BoundaryPoint>& L = loops[l];
    const size_t j = p - base[l];
    return box(L[j].uv, L[(j + 1) % L.size()].uv);
  }
  /** The tree from every segment's box as it is now (those not finite apart, met by every query). */
  void build() {
    items.clear(), apart.clear(), added.clear(), nodes.clear();
    for (size_t p = 0; p < base.back(); p++) {
      const Box g = boxOf(p);
      if (finite(g)) items.push_back({g, p});
      else apart.push_back(p);
    }
    if (items.empty()) return;
    nodes.push_back({});
    make(0, 0, items.size());
  }
  void make(uint32_t k, size_t lo, size_t hi) {
    Box all = items[lo].box;
    double cu0 = kInf, cu1 = -kInf, cv0 = kInf, cv1 = -kInf;
    for (size_t q = lo; q < hi; q++) {
      const Box& g = items[q].box;
      all = {std::min(all.u0, g.u0), std::max(all.u1, g.u1), std::min(all.v0, g.v0), std::max(all.v1, g.v1)};
      const double cu = g.u0 + g.u1, cv = g.v0 + g.v1;
      cu0 = std::min(cu0, cu), cu1 = std::max(cu1, cu), cv0 = std::min(cv0, cv), cv1 = std::max(cv1, cv);
    }
    if (hi - lo <= kIndexLeaf) {
      nodes[k] = {all, static_cast<uint32_t>(lo), static_cast<uint32_t>(hi - lo)};
      return;
    }
    const bool alongU = cu1 - cu0 >= cv1 - cv0;
    const size_t mid = lo + (hi - lo) / 2;
    std::nth_element(items.begin() + static_cast<std::ptrdiff_t>(lo), items.begin() + static_cast<std::ptrdiff_t>(mid),
      items.begin() + static_cast<std::ptrdiff_t>(hi), [alongU](const Item& x, const Item& y) {
        return alongU ? x.box.u0 + x.box.u1 < y.box.u0 + y.box.u1 : x.box.v0 + x.box.v1 < y.box.v0 + y.box.v1;
      });
    const uint32_t c = static_cast<uint32_t>(nodes.size());
    nodes[k] = {all, c, 0};
    nodes.push_back({}), nodes.push_back({});
    make(c, lo, mid), make(c + 1, mid, hi);
  }

  static constexpr double kInf = std::numeric_limits<double>::infinity();
  std::vector<std::vector<BoundaryPoint>>& loops;
  std::vector<size_t> base;  // loop l's point j: base[l] + j, also the segment from it to the next
  std::vector<Item> items;  // the tree's segments, each leaf's together
  std::vector<Node> nodes;  // the root first
  std::vector<size_t> apart;  // segments whose boxes weren't finite when the tree was built
  std::vector<Item> added;  // moved segments' boxes since then
  mutable std::vector<uint32_t> work;  // any's stack
  mutable std::vector<uint32_t> stamp;  // forEach's: a segment's last query
  mutable uint32_t epoch = 0;
  mutable uint64_t examined = 0;
  uint64_t moves = 0;
};

/**
 * repairTouches' pairs in a pass, as its scan gives them: for segment s of `segs` (Seg: its loop, its index there and
 * its u extent lo..hi when the pass began; sorted by lo), the t after it in that order up to the first for which
 * lo <= s's hi fails (a lo past it, or not a number: then the order isn't sorted either, so that first is searched
 * for, not assumed), ascending, but only those whose box may meet s's as it is now (LoopIndex). After a move (the
 * index's version), s's candidates are found again from where they are.
 */
template <class Seg>
class TouchPairs {
public:
  TouchPairs(const LoopIndex& index, const std::vector<std::vector<BoundaryPoint>>& loops, const std::vector<Seg>& segs)
    : index(index), loops(loops), segs(segs), segOf(loops.size()) {
    for (size_t l = 0; l < loops.size(); l++) segOf[l].assign(loops[l].size(), kNone);
    for (size_t s = 0; s < segs.size(); s++) segOf[segs[s].loop][segs[s].i] = s;
    const size_t n = segs.size();
    nextNan.assign(n + 1, n);
    for (size_t s = n; s-- > 0;) nextNan[s] = std::isnan(segs[s].lo) ? s : nextNan[s + 1];
    while (leaves < n) leaves *= 2;
    most.assign(2 * leaves, -kInf);
    for (size_t s = 0; s < n; s++) most[leaves + s] = std::isnan(segs[s].lo) ? -kInf : segs[s].lo;
    for (size_t k = leaves; k-- > 1;) most[k] = std::max(most[2 * k], most[2 * k + 1]);
  }
  /** Segment s's first candidate, segs.size() if none. */
  size_t first(size_t s) { return gather(s, s); }
  /** Segment s's candidate after t, segs.size() if none. */
  size_t next(size_t s, size_t t) {
    if (index.version() != version) return gather(s, t);
    while (at < cand.size() && cand[at] <= t) at++;
    return at < cand.size() ? cand[at] : segs.size();
  }
private:
  static constexpr size_t kNone = static_cast<size_t>(-1);
  static constexpr double kInf = std::numeric_limits<double>::infinity();
  /** The first t after s for which segs[t].lo <= segs[s].hi fails, segs.size() if none. */
  size_t stopOf(size_t s) const {
    const double hi = segs[s].hi;
    if (std::isnan(hi)) return s + 1;
    // (The first leaf from s + 1 on whose lo is past hi: up from it while what's right of the path is all within,
    // then down.)
    size_t k = leaves + s + 1, past = segs.size();
    if (k < 2 * leaves) {
      while (true) {
        if (most[k] > hi) break;
        while (k % 2 == 1) k /= 2;  // (a right child: go up until a left one)
        if (k <= 1) {
          k = 0;
          break;
        }
        k++;
      }
      if (k) {
        while (k < leaves) k = most[2 * k] > hi ? 2 * k : 2 * k + 1;
        past = k - leaves;
      }
    }
    return std::min({past, nextNan[std::min(s + 1, segs.size())], segs.size()});
  }
  size_t gather(size_t s, size_t t) {
    version = index.version(), cand.clear(), at = 0;
    if (stop == kNone || s != stopFor) stop = stopOf(s), stopFor = s;
    const std::vector<BoundaryPoint>& L = loops[segs[s].loop];
    index.forEach(LoopIndex::box(L[segs[s].i].uv, L[(segs[s].i + 1) % L.size()].uv), [&](int l, size_t j) {
      const size_t g = segOf[l][j];
      if (g != kNone && g > t && g < stop) cand.push_back(g);
    });
    std::sort(cand.begin(), cand.end());
    return next(s, t);
  }

  const LoopIndex& index;
  const std::vector<std::vector<BoundaryPoint>>& loops;
  const std::vector<Seg>& segs;
  std::vector<std::vector<size_t>> segOf;  // loop l's segment j's index in segs, or kNone
  std::vector<size_t> nextNan;  // the first index from s on whose lo isn't a number
  std::vector<double> most;  // a tree over lo, leaves from `leaves` on: each node the most of its leaves (NaN least)
  size_t leaves = 1, stop = kNone, stopFor = kNone;
  std::vector<size_t> cand;  // s's after the t asked, ascending
  size_t at = 0;
  uint64_t version = 0;
};

}  // namespace tesskerne

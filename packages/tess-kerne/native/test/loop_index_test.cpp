// loop_index.h against scans over every segment, on random loops: LoopIndex's any and forEach (every segment whose
// box meets the query's found, forEach's each once, any's answer the scan's) before and after points move, with
// points not finite (NaN, infinite), loops of one and two points, every point at one place, long runs, outliers and
// anisotropic (u, v); and TouchPairs' pairs, with points moved where a pair crosses, against repairTouches' scan.
#include "../src/loop_index.h"

#include <cad_geom/predicates.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <random>
#include <set>
#include <utility>
#include <vector>

#include "check.h"

using namespace tesskerne;
using cadgeom::Vec2;

namespace {

using Loops = std::vector<std::vector<BoundaryPoint>>;

/** Segments ab and cd cross (exactly, interiors only). */
bool crosses(Vec2 a, Vec2 b, Vec2 c, Vec2 d) {
  const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
  const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

bool meets(const LoopIndex::Box& x, const LoopIndex::Box& y) {
  return x.u0 <= y.u1 && y.u0 <= x.u1 && x.v0 <= y.v1 && y.v0 <= x.v1;
}

struct Random {
  std::mt19937_64 g;
  explicit Random(uint64_t seed) : g(seed) {}
  double real(double lo, double hi) { return std::uniform_real_distribution<double>(lo, hi)(g); }
  size_t below(size_t n) { return static_cast<size_t>(std::uniform_int_distribution<uint64_t>(0, n - 1)(g)); }
  bool chance(double p) { return real(0, 1) < p; }
};

/** Random loops in [0, su] x [0, sv]: walks of short steps, some jumps (long segments), sizes 0, 1, 2 and more. */
Loops randomLoops(Random& r, double su, double sv, bool nan) {
  Loops loops;
  const size_t count = 1 + r.below(6);
  for (size_t l = 0; l < count; l++) {
    const size_t k = r.chance(0.2) ? r.below(3) : 3 + r.below(400);
    std::vector<BoundaryPoint> L(k);
    Vec2 p{r.real(0, su), r.real(0, sv)};
    for (size_t i = 0; i < k; i++) {
      if (r.chance(0.03)) p = {r.real(0, su), r.real(0, sv)};
      else
        p = {std::clamp(p.x + r.real(-0.02, 0.02) * su, 0.0, su), std::clamp(p.y + r.real(-0.02, 0.02) * sv, 0.0, sv)};
      L[i].uv = p;
      // (Not finite: NaN, which meets nothing, or an infinity, whose box can meet.)
      if (nan && r.chance(0.01)) L[i].uv.x = r.chance(0.5) ? std::nan("") : r.chance(0.5) ? HUGE_VAL : -HUGE_VAL;
    }
    loops.push_back(std::move(L));
  }
  return loops;
}

LoopIndex::Box segBox(const Loops& loops, int l, size_t j) {
  const auto& L = loops[l];
  return LoopIndex::box(L[j].uv, L[(j + 1) % L.size()].uv);
}

/** Every query's forEach and any against the scan's; returns the queries made. */
int checkQueries(Random& r, const Loops& loops, const LoopIndex& index, double su, double sv) {
  int queries = 0;
  for (int q = 0; q < 40; q++, queries++) {
    const double w = r.chance(0.2) ? r.real(0, 1) : r.real(0, 0.05), h = r.chance(0.2) ? r.real(0, 1) : r.real(0, 0.05);
    const Vec2 a{r.real(-0.1, 1.1) * su, r.real(-0.1, 1.1) * sv}, b{a.x + w * su, a.y + h * sv};
    const LoopIndex::Box B = LoopIndex::box(a, b);
    std::set<std::pair<int, size_t>> seen;
    bool twice = false;
    index.forEach(B, [&](int l, size_t j) { twice = !seen.insert({l, j}).second || twice; });
    CHECK(!twice);
    bool missed = false, crossing = false;
    for (size_t l = 0; l < loops.size(); l++)
      for (size_t j = 0; j < loops[l].size(); j++) {
        if (meets(segBox(loops, static_cast<int>(l), j), B) && !seen.count({static_cast<int>(l), j})) missed = true;
        const auto& L = loops[l];
        crossing = crossing || crosses(a, b, L[j].uv, L[(j + 1) % L.size()].uv);
      }
    CHECK(!missed);
    CHECK_EQ(index.any(B, [&](int l, size_t j) {
      const auto& L = loops[l];
      return crosses(a, b, L[j].uv, L[(j + 1) % L.size()].uv);
    }), crossing);
  }
  return queries;
}

void moveSome(Random& r, const Loops& loops, LoopIndex& index, double su, double sv) {
  for (int m = 0; m < 30; m++) {
    const size_t l = r.below(loops.size());
    if (loops[l].empty()) continue;
    const size_t j = r.below(loops[l].size());
    const Vec2 p = loops[l][j].uv;
    // (Far, or near in u alone or in v alone.)
    index.move(static_cast<int>(l), j, r.chance(0.3) ? Vec2{r.real(0, su), r.real(0, sv)}
      : r.chance(0.5) ? Vec2{p.x + r.real(-0.01, 0.01) * su, p.y} : Vec2{p.x, p.y + r.real(-0.01, 0.01) * sv});
  }
}

struct Seg {
  int loop;
  size_t i;
  double lo, hi;
};

std::vector<Seg> segsOf(const Loops& loops) {
  std::vector<Seg> segs;
  for (size_t l = 0; l < loops.size(); l++)
    for (size_t i = 0; i < loops[l].size(); i++) {
      if (loops[l].size() < 3 || i % 7 == 3) continue;  // (not every segment one of repairTouches')
      const Vec2 a = loops[l][i].uv, b = loops[l][(i + 1) % loops[l].size()].uv;
      segs.push_back({static_cast<int>(l), i, std::min(a.x, b.x), std::max(a.x, b.x)});
    }
  std::stable_sort(segs.begin(), segs.end(), [](const Seg& x, const Seg& y) { return x.lo < y.lo; });
  return segs;
}

/** The pairs that cross, in order, with a point moved (by a random draw) at each: by the scan, or by TouchPairs. */
std::vector<std::pair<size_t, size_t>> crossings(Loops loops, uint64_t seed, double su, double sv, bool indexed) {
  Random r(seed);
  const std::vector<Seg> segs = segsOf(loops);
  LoopIndex index(loops);
  TouchPairs<Seg> pairs(index, loops, segs);
  std::vector<std::pair<size_t, size_t>> out;
  auto at = [&](size_t s, size_t t) {
    const auto &LA = loops[segs[s].loop], &LB = loops[segs[t].loop];
    if (!crosses(LA[segs[s].i].uv, LA[(segs[s].i + 1) % LA.size()].uv, LB[segs[t].i].uv,
      LB[(segs[t].i + 1) % LB.size()].uv))
      return;
    out.push_back({s, t});
    // (A point of either loop moved, near or far, or two in a row (moveRun's way).)
    const int l = r.chance(0.5) ? segs[s].loop : segs[t].loop;
    const size_t j = r.below(loops[l].size());
    index.move(l, j, r.chance(0.5) ? Vec2{r.real(0, su), r.real(0, sv)} : loops[l][j].uv + Vec2{0.001 * su, 0});
    if (r.chance(0.3)) index.move(l, (j + 1) % loops[l].size(), {r.real(0, su), r.real(0, sv)});
  };
  for (size_t s = 0; s < segs.size(); s++) {
    if (indexed)
      for (size_t t = pairs.first(s); t < segs.size(); t = pairs.next(s, t)) at(s, t);
    else
      for (size_t t = s + 1; t < segs.size() && segs[t].lo <= segs[s].hi; t++) at(s, t);
  }
  return out;
}

}  // namespace

TEST_CASE("LoopIndex: forEach finds every segment whose box meets the query's, each once; any is the scan's") {
  int queries = 0;
  for (uint64_t seed = 1; seed <= 30; seed++) {
    Random r(seed);
    // (Anisotropic: u in radians, v in millimetres, and the other way.)
    const double su = seed % 3 == 0 ? 6.28 : seed % 3 == 1 ? 500 : 1;
    const double sv = seed % 3 == 0 ? 500 : seed % 3 == 1 ? 0.01 : 1;
    Loops loops = randomLoops(r, su, sv, seed % 5 == 0);
    LoopIndex index(loops);
    queries += checkQueries(r, loops, index, su, sv);
    for (int round = 0; round < 3; round++) {
      moveSome(r, loops, index, su, sv);
      queries += checkQueries(r, loops, index, su, sv);
    }
  }
  CHECK(queries > 1000);
}

TEST_CASE("LoopIndex: a small box's query visits few of many short segments, before and after they move") {
  // (A 200 x 200 grid of squares, each a loop of 4 points, 160,000 segments; a query the size of one square visits a
  // few dozen. Moved squares' segments are found at their new places, and only near them.)
  Loops loops;
  for (int i = 0; i < 200; i++)
    for (int j = 0; j < 200; j++) {
      std::vector<BoundaryPoint> L(4);
      const double u = i, v = 0.01 * j;
      L[0].uv = {u, v}, L[1].uv = {u + 0.5, v}, L[2].uv = {u + 0.5, v + 0.005}, L[3].uv = {u, v + 0.005};
      loops.push_back(std::move(L));
    }
  LoopIndex index(loops);
  auto visits = [&](Vec2 a, Vec2 b) {
    int n = 0;
    index.forEach(LoopIndex::box(a, b), [&](int, size_t) { n++; });
    return n;
  };
  CHECK(visits({100.1, 1.001}, {100.2, 1.002}) <= 64);
  for (int k = 0; k < 1000; k++) {
    auto& L = loops[static_cast<size_t>(k) * 37 % loops.size()];
    for (size_t j = 0; j < L.size(); j++)
      index.move(static_cast<int>(static_cast<size_t>(k) * 37 % loops.size()), j, L[j].uv + Vec2{0.25, 0.0025});
  }
  CHECK(visits({100.1, 1.001}, {100.2, 1.002}) <= 128);
  CHECK(visits({-5, -5}, {-4, -4}) <= 64);
}

TEST_CASE("LoopIndex: two long runs nearly level in (u, v), a thread face's long edges: a segment's query visits few") {
  // (One loop out along v = 0 and back along v = 1 in 200,000 steps each, v varying by 1e-9 along them: sized by the
  // segments' boxes, a grid gave u a few dozen columns and every query thousands of segments.)
  Loops loops(1);
  auto& L = loops[0];
  const int n = 200000;
  for (int i = 0; i < n; i++) L.push_back({}), L.back().uv = {static_cast<double>(i) / n, 1e-9 * (i % 3)};
  for (int i = n; i-- > 0;) L.push_back({}), L.back().uv = {static_cast<double>(i) / n, 1 + 1e-9 * (i % 3)};
  const LoopIndex index(loops);
  int most = 0;
  for (int q = 0; q < 1000; q++) {
    const size_t j = static_cast<size_t>(q) * 397 % (L.size() - 1);
    int visits = 0;
    index.forEach(LoopIndex::box(L[j].uv, L[j + 1].uv), [&](int, size_t) { visits++; });
    most = std::max(most, visits);
  }
  CHECK(most <= 32);
}

TEST_CASE("LoopIndex: a query on a long level run looks at few nodes and boxes, before and after many moves") {
  // (The cost, not the answer: a tree that doesn't prune by its nodes' boxes, splits a run along u across v, or never
  // takes its moved segments back in answers the same, only slower.)
  Loops loops(1);
  auto& L = loops[0];
  const int n = 100000;
  for (int i = 0; i < n; i++) L.push_back({}), L.back().uv = {static_cast<double>(i) / n, 1e-9 * (i % 3)};
  for (int i = n; i-- > 0;) L.push_back({}), L.back().uv = {static_cast<double>(i) / n, 1 + 1e-9 * (i % 3)};
  LoopIndex index(loops);
  auto perQuery = [&] {
    const uint64_t before = index.cost();
    for (int q = 0; q < 1000; q++) {
      const size_t j = static_cast<size_t>(q) * 397 % (L.size() - 1);
      index.forEach(LoopIndex::box(L[j].uv, L[j + 1].uv), [](int, size_t) {});
    }
    return static_cast<double>(index.cost() - before) / 1000;
  };
  // (About 2 x 2 log2(n / 8) nodes and a few leaves' boxes: under 200 at this size; a scan is 200,000.)
  CHECK(perQuery() < 200);
  for (int k = 0; k < 5000; k++) {
    const size_t j = static_cast<size_t>(k) * 7919 % L.size();
    index.move(0, j, L[j].uv + Vec2{0, 1e-12});
  }
  CHECK(perQuery() < 400);
}

TEST_CASE("LoopIndex: far outliers: a small box's query still visits few segments") {
  // (The squares again, 40,000 segments, with loops far off: a chord across everything, points 1e9 away in u and in
  // v: none of them may make the many near the query visited.)
  for (int far = 0; far < 3; far++) {
    Loops loops;
    for (int i = 0; i < 100; i++)
      for (int j = 0; j < 100; j++) {
        std::vector<BoundaryPoint> L(4);
        const double u = 0.01 * i, v = j;
        L[0].uv = {u, v}, L[1].uv = {u + 0.005, v}, L[2].uv = {u + 0.005, v + 0.5}, L[3].uv = {u, v + 0.5};
        loops.push_back(std::move(L));
      }
    std::vector<BoundaryPoint> F(2);
    if (far == 0) F[0].uv = {-1e9, -1e9}, F[1].uv = {1e9, 1e9};
    if (far == 1) F[0].uv = {1e9, 50}, F[1].uv = {1e9 + 1, 50};
    if (far == 2) F[0].uv = {0.5, 1e9}, F[1].uv = {0.5, 1e9 + 1};
    loops.push_back(F);
    const LoopIndex index(loops);
    int n = 0;
    index.forEach(LoopIndex::box({0.501, 50.1}, {0.502, 50.2}), [&](int, size_t) { n++; });
    CHECK(n <= 64);
  }
}

TEST_CASE("LoopIndex: every point at one place, a loop of one point, and no loops") {
  Loops one(2, std::vector<BoundaryPoint>(5));
  for (auto& L : one)
    for (auto& p : L) p.uv = {1, 2};
  one.push_back(std::vector<BoundaryPoint>(1));
  one.back()[0].uv = {1, 2};
  LoopIndex index(one);
  int n = 0;
  index.forEach(LoopIndex::box({1, 2}, {1, 2}), [&](int, size_t) { n++; });
  CHECK_EQ(n, 11);
  n = 0;
  index.forEach(LoopIndex::box({1.5, 2}, {3, 4}), [&](int, size_t) { n++; });
  CHECK(n <= 11);
  Loops none;
  const LoopIndex empty(none);
  CHECK(!empty.any(LoopIndex::box({0, 0}, {1, 1}), [](int, size_t) { return true; }));
}

TEST_CASE("TouchPairs: the crossing pairs and their order as repairTouches' scan, points moving as they're found") {
  size_t found = 0;
  for (uint64_t seed = 1; seed <= 40; seed++) {
    Random r(seed);
    const double su = seed % 2 ? 6.28 : 1, sv = seed % 2 ? 100 : 1;
    const Loops loops = randomLoops(r, su, sv, seed % 7 == 0);
    const auto scan = crossings(loops, seed, su, sv, false), indexed = crossings(loops, seed, su, sv, true);
    CHECK(scan == indexed);
    found += scan.size();
  }
  CHECK(found > 500);
}

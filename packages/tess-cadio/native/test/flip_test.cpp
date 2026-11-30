// flip.h on hand-made meshes in (u, v): a square's two triangles (0, 1, 2) and (0, 2, 3), the first said turned,
// flipped to the other diagonal where every condition holds, and left where any one of them doesn't; a refused one
// leaving rejected; the triangles' indices kept. A hexagon's fan about its centre collapsed onto a corner, and not
// where the centre is fixed, the link isn't two, a triangle would fold or a point has no (u, v). flipShape on the
// same square and on a strip of them: flipped where `better` holds and nothing forbids it, the passes and the tail
// ending it; its later passes against passes over every triangle on random grids.
#include "../src/flip.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <set>
#include <vector>

#include "check.h"

using namespace tesscadio;
using cadgeom::Vec2;
using cadgeom::Vec3;

namespace {

bool hasEdge(const std::vector<int32_t>& T, int32_t a, int32_t b) {
  for (size_t t = 0; t + 2 < T.size(); t += 3)
    for (int k = 0; k < 3; k++)
      if ((T[t + k] == a && T[t + (k + 1) % 3] == b) || (T[t + k] == b && T[t + (k + 1) % 3] == a)) return true;
  return false;
}

/** Twice the signed area of each triangle in (u, v): all positive (counterclockwise). */
bool counterclockwise(const std::vector<Vec2>& uv, const std::vector<int32_t>& T) {
  for (size_t t = 0; t + 2 < T.size(); t += 3) {
    const Vec2 p = uv[T[t]], q = uv[T[t + 1]], r = uv[T[t + 2]];
    if (!((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0)) return false;
  }
  return true;
}

struct Square {
  std::vector<Vec2> uv{{0, 0}, {1, 0}, {1, 1}, {0, 1}};
  std::vector<int32_t> T{0, 1, 2, 0, 2, 3};
  std::vector<int32_t> rejected;
  std::set<std::pair<int32_t, int32_t>> fixed{{0, 1}, {1, 2}, {2, 3}, {0, 3}};  // its boundary
  // (The first triangle turned, by its corners as a set: a flip's new triangles aren't.)
  TrianglePredicate turned = [](int32_t a, int32_t b, int32_t c) {
    std::vector<int32_t> s{a, b, c};
    std::sort(s.begin(), s.end());
    return s == std::vector<int32_t>{0, 1, 2};
  };
  TrianglePredicate accepted = [](int32_t, int32_t, int32_t) { return true; };
  TrianglePredicate barred = [](int32_t, int32_t, int32_t) { return false; };
  int run() { return flipTurned(uv, T, rejected, fixed, turned, accepted, barred); }
};

}  // namespace

TEST_CASE("a turned triangle flipped with its neighbour across their interior edge: the square's other diagonal, "
  "both counterclockwise, the indices' triangles rewritten in place") {
  Square s;
  CHECK_EQ(s.run(), 1);
  CHECK(hasEdge(s.T, 1, 3));
  CHECK(!hasEdge(s.T, 0, 2));
  CHECK(counterclockwise(s.uv, s.T));
  CHECK_EQ(s.T.size(), 6u);
  for (auto [a, b] : s.fixed) CHECK(hasEdge(s.T, a, b));
}

TEST_CASE("no flip where the quadrilateral isn't convex across the new diagonal") {
  // (Reflex at 0, then at 2: the diagonal 1-3 passes outside the quadrilateral, the one new triangle or the other
  // clockwise.)
  for (int at : {0, 2}) {
    Square s;
    s.uv[at] = at == 0 ? Vec2{0.7, 0.7} : Vec2{0.3, 0.3};
    REQUIRE(counterclockwise(s.uv, s.T));
    CHECK_EQ(s.run(), 0);
    CHECK(hasEdge(s.T, 0, 2));
  }
}

TEST_CASE("no flip where a new triangle would be turned too, or not accepted, or either is barred, or the edge is "
  "fixed") {
  {
    Square s;
    s.turned = [](int32_t a, int32_t b, int32_t c) {
      std::vector<int32_t> v{a, b, c};
      std::sort(v.begin(), v.end());
      return v == std::vector<int32_t>{0, 1, 2} || v == std::vector<int32_t>{1, 2, 3};
    };
    CHECK_EQ(s.run(), 0);
    CHECK(hasEdge(s.T, 0, 2));
  }
  {
    Square s;
    // (Neither new triangle accepted: each has the new diagonal's corners, 1 and 3.)
    s.accepted = [](int32_t a, int32_t b, int32_t c) {
      return !((a == 1 || b == 1 || c == 1) && (a == 3 || b == 3 || c == 3));
    };
    CHECK_EQ(s.run(), 0);
    CHECK(hasEdge(s.T, 0, 2));
  }
  {
    Square s;
    s.barred = [](int32_t a, int32_t b, int32_t c) { return a == 3 || b == 3 || c == 3; };  // the neighbour
    CHECK_EQ(s.run(), 0);
  }
  {
    Square s;
    s.fixed.insert({0, 2});
    CHECK_EQ(s.run(), 0);
  }
}

TEST_CASE("a refused turned triangle flipped leaves rejected, the others' entries kept") {
  Square s;
  s.uv.push_back({2, 0}), s.uv.push_back({2, 1});
  s.T.insert(s.T.end(), {1, 4, 5, 1, 5, 2});  // (a second square beside, triangles 2 and 3, untouched)
  s.fixed = {{0, 1}, {1, 2}, {2, 3}, {0, 3}, {1, 4}, {4, 5}, {2, 5}};
  s.rejected = {0, 3};
  CHECK_EQ(s.run(), 1);
  CHECK(s.rejected == std::vector<int32_t>{3});
  CHECK(hasEdge(s.T, 1, 3));
}

namespace {

/**
 * A regular hexagon's corners 1 to 6 about its centre 0 at (10, 10), the fan (0, i, i + 1) counterclockwise. (Off the
 * origin, so that a point's missing (u, v) taken as (0, 0) would judge a triangle rather than coincide with 0.)
 */
struct Hexagon {
  std::vector<Vec2> uv{{10, 10}};
  std::vector<int32_t> T;
  std::set<std::pair<int32_t, int32_t>> fixed;
  std::vector<size_t> gone;
  Hexagon() {
    for (int i = 0; i < 6; i++) uv.push_back({10 + std::cos(i * M_PI / 3), 10 + std::sin(i * M_PI / 3)});
    for (int i = 1; i <= 6; i++) T.insert(T.end(), {0, i, i % 6 + 1});
  }
  int32_t missing = -1;  // (a point with no (u, v))
  UvOf uvOf = [this](int32_t v, Vec2& out) {
    if (v < 0 || static_cast<size_t>(v) >= uv.size() || v == missing) return false;
    out = uv[v];
    return true;
  };
  bool run(int32_t C = 0, int32_t E = 1) { return collapseVertex(uvOf, T, C, E, fixed, gone); }
};

}  // namespace

TEST_CASE("a point collapsed onto a neighbour: its triangles take it, the two that had both to go, highest first; "
  "none folds") {
  Hexagon h;
  REQUIRE(h.run());
  CHECK(h.gone == (std::vector<size_t>{5, 0}));  // (0, 1, 2) and (0, 6, 1)
  for (size_t t = 0; t < 6; t++) {
    if (t == 0 || t == 5) continue;
    const int32_t* q = &h.T[3 * t];
    CHECK(q[0] == 1 || q[1] == 1 || q[2] == 1);
    CHECK(q[0] != 0 && q[1] != 0 && q[2] != 0);
  }
  std::vector<int32_t> kept;
  for (size_t t = 1; t < 5; t++) kept.insert(kept.end(), h.T.begin() + 3 * t, h.T.begin() + 3 * t + 3);
  CHECK(counterclockwise(h.uv, kept));
}

TEST_CASE("no collapse where the point is on a fixed segment, its link with the neighbour isn't two points, a "
  "triangle would fold, or a point has no (u, v); the triangles unchanged") {
  {
    Hexagon h;
    h.fixed.insert({0, 3});
    const std::vector<int32_t> before = h.T;
    CHECK(!h.run());
    CHECK(h.T == before);
    CHECK(h.gone.empty());
  }
  {
    Hexagon h;
    h.uv.push_back({13, 13});
    h.T.insert(h.T.end(), {1, 3, 7});  // (3 a neighbour of 1 besides: the collapse would join two sheets)
    const std::vector<int32_t> before = h.T;
    CHECK(!h.run());
    CHECK(h.T == before);
  }
  {
    Hexagon h;
    h.uv[2] = {10.2, 10.3};  // ((1, 2, 3) would turn clockwise)
    const std::vector<int32_t> before = h.T;
    REQUIRE(counterclockwise(h.uv, h.T));
    CHECK(!h.run());
    CHECK(h.T == before);
  }
  {
    Hexagon h;
    h.missing = 3;  // (3 has no (u, v); taken as (0, 0), its two triangles would keep their signs)
    CHECK(!h.run());
  }
}

TEST_CASE("foldedEdges: an edge at the pole used twice the same way counted (more than twice, once), a manifold "
  "fan none; edges away from the pole not counted") {
  // (A fan about pole 0 over ring 1-2-3, and a triangle (4, 1, 2) beyond segment 1-2.)
  const std::vector<int32_t> weld{0, 1, 2, 3, 4};
  const std::vector<char> near{1, 0, 0, 0, 0};
  // Manifold: the fan's (0, 2, 1) runs 2 -> 1, against (4, 1, 2)'s 1 -> 2.
  CHECK_EQ(foldedEdges({0, 2, 1, 0, 3, 2, 4, 1, 2}, weld, near), 0);
  // Folded: the fan's (0, 1, 2) on (4, 1, 2)'s side, 1 -> 2 twice (not at the pole: not counted) and 2 -> 0 twice
  // with the next fan triangle (counted).
  CHECK_EQ(foldedEdges({0, 1, 2, 0, 3, 2, 4, 1, 2}, weld, near), 1);
  // Away from the pole: 1 -> 2 twice, no corner at it.
  CHECK_EQ(foldedEdges({4, 1, 2, 3, 1, 2}, weld, near), 0);
  // More than twice (so twice the same way): 0 -> 1 twice and 1 -> 0 once, one edge.
  CHECK_EQ(foldedEdges({0, 1, 2, 1, 0, 3, 0, 1, 4}, weld, near), 1);
  // Welded: 3 and 1 one point, so (0, 3, 2) and (0, 1, 4) share 0 -> 1 twice.
  CHECK_EQ(foldedEdges({0, 3, 2, 0, 1, 4}, std::vector<int32_t>{0, 1, 2, 1, 4}, near), 1);
  // Two triangles each with an edge whose ends weld together (1 and 3, at the pole too): not edges, so nothing.
  CHECK_EQ(foldedEdges({0, 1, 3, 2, 1, 3}, std::vector<int32_t>{0, 1, 2, 1, 4}, std::vector<char>{1, 1, 0, 1, 0}), 0);
}

TEST_CASE("windingFaults: a face's triangles each wound as their neighbours none; one triangle's winding swapped, its "
  "edges each used twice the same way counted, anywhere; points welded as one") {
  // A fan of four triangles about centre 0 over the square 1-2-3-4, each counterclockwise.
  const std::vector<int32_t> fan{0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1}, weld{0, 1, 2, 3, 4};
  CHECK_EQ(windingFaults(fan, weld), 0);
  // (0, 3, 2) for (0, 2, 3): its edges to the centre each used twice the same way, with its neighbours'.
  std::vector<int32_t> swapped = fan;
  std::swap(swapped[4], swapped[5]);
  CHECK_EQ(windingFaults(swapped, weld), 2);
  // Point 4 a copy of point 1 as shipped (welded): (0, 4, 1) degenerate, left out; (0, 3, 4) then runs 1 -> 0
  // against (0, 1, 2)'s 0 -> 1: none.
  CHECK_EQ(windingFaults(fan, std::vector<int32_t>{0, 1, 2, 3, 1}), 0);
  // An edge used three times (a fin): counted once.
  CHECK_EQ(windingFaults({0, 1, 2, 1, 0, 3, 0, 1, 4}, std::vector<int32_t>{0, 1, 2, 3, 4}), 1);
}

TEST_CASE("sectorKeep: a fan chain's points kept where they turn one way within the sector its ends bound; a step "
  "back, one past the far end and a needle left out; a sector past half a turn whole; either direction") {
  const double d = M_PI / 180, minTurn = 1e-3;
  // Monotone, 0 -> 90 degrees: all kept.
  CHECK(sectorKeep(0, {20 * d, 45 * d, 70 * d}, 90 * d, minTurn) == (std::vector<size_t>{0, 1, 2}));
  // A step back (45 then 30): the 30 left out.
  CHECK(sectorKeep(0, {20 * d, 45 * d, 30 * d, 70 * d}, 90 * d, minTurn) == (std::vector<size_t>{0, 1, 3}));
  // Past the far end (95 before 90): left out; and one before the first end (-3).
  CHECK(sectorKeep(0, {-3 * d, 45 * d, 95 * d}, 90 * d, minTurn) == (std::vector<size_t>{1}));
  // A needle: a point a hundredth of a degree from the first end.
  CHECK(sectorKeep(0, {0.01 * d, 45 * d}, 90 * d, minTurn) == (std::vector<size_t>{1}));
  // Past half a turn, 0 -> 300 degrees round: all kept (each against the far end wrapped would drop those past 120).
  CHECK(sectorKeep(0, {60 * d, 120 * d, 180 * d, 240 * d}, 300 * d, minTurn) ==
    (std::vector<size_t>{0, 1, 2, 3}));
  // The other way round, 90 -> 0: a step back (60 then 75) left out.
  CHECK(sectorKeep(90 * d, {60 * d, 75 * d, 30 * d}, 0, minTurn) == (std::vector<size_t>{0, 2}));
  // Across +/-180 degrees the negative way, -170 -> -179 -> 179 -> 170: each step wrapped, all kept.
  CHECK(sectorKeep(-170 * d, {-179 * d, 179 * d}, 170 * d, minTurn) == (std::vector<size_t>{0, 1}));
  // No points; and no turn at all: all.
  CHECK(sectorKeep(0, {}, 90 * d, minTurn).empty());
  CHECK(sectorKeep(0, {0, 0}, 0, minTurn) == (std::vector<size_t>{0, 1}));
}

namespace {

/** A strip of n unit squares along x, each two triangles (2i, 2i + 2, 2i + 3) and (2i, 2i + 3, 2i + 1). */
struct Strip {
  std::vector<Vec2> uv;
  std::vector<int32_t> T, rejected;
  std::set<std::pair<int32_t, int32_t>> fixed;
  explicit Strip(int n) {
    for (int i = 0; i <= n; i++) uv.push_back({double(i), 0}), uv.push_back({double(i), 1});
    for (int32_t i = 0; i < n; i++) {
      const int32_t a = 2 * i, b = 2 * i + 1, c = 2 * i + 2, d = 2 * i + 3;
      T.insert(T.end(), {a, c, d, a, d, b});
      fixed.insert({a, c}), fixed.insert({b, d}), fixed.insert({a, b});
    }
    fixed.insert({2 * n, 2 * n + 1});  // (every side but the diagonals)
  }
  int run(const FlipBetter& better, int passes, double tail, std::vector<int32_t>* flipped = nullptr,
    const TrianglePredicate& barred = [](int32_t, int32_t, int32_t) { return false; }) {
    return flipShape(uv, T, rejected, fixed, barred, better, passes, tail, flipped);
  }
};

/**
 * flipShape's rules with every triangle visited every pass (no fixed sides, none barred, none refused): the reference
 * its later passes (only the triangles beside the last pass's flips) must match on a valid triangulation.
 */
int everyPass(const std::vector<Vec2>& uv, std::vector<int32_t>& T, const FlipBetter& better, int maxPasses) {
  const size_t nt = T.size() / 3;
  auto key = [](int32_t a, int32_t b) { return std::pair<int32_t, int32_t>{std::min(a, b), std::max(a, b)}; };
  auto area2 = [&](int32_t a, int32_t b, int32_t c) {
    return (uv[b].x - uv[a].x) * (uv[c].y - uv[a].y) - (uv[b].y - uv[a].y) * (uv[c].x - uv[a].x);
  };
  int flips = 0;
  for (int pass = 0; pass < maxPasses; pass++) {
    std::set<std::pair<int32_t, int32_t>> sides;
    for (size_t t = 0; t < nt; t++)
      for (int k = 0; k < 3; k++) sides.insert(key(T[3 * t + k], T[3 * t + (k + 1) % 3]));
    std::vector<char> done(nt, 0);
    int now = 0;
    for (size_t t = 0; t < nt; t++) {
      if (done[t]) continue;
      for (int k = 0; k < 3; k++) {
        const int32_t a = T[3 * t + k], b = T[3 * t + (k + 1) % 3], c = T[3 * t + (k + 2) % 3];
        size_t u = nt;
        int32_t d = -1;
        for (size_t w = 0; w < nt && u == nt; w++)
          for (int j = 0; j < 3; j++)
            if (w != t && T[3 * w + j] == b && T[3 * w + (j + 1) % 3] == a) u = w, d = T[3 * w + (j + 2) % 3];
        if (u == nt || done[u] || sides.count(key(c, d))) continue;
        if (!(area2(c, a, d) > 0) || !(area2(c, d, b) > 0) || !better(a, b, c, d)) continue;
        T[3 * t] = c, T[3 * t + 1] = a, T[3 * t + 2] = d;
        T[3 * u] = c, T[3 * u + 1] = d, T[3 * u + 2] = b;
        sides.erase(key(a, b)), sides.insert(key(c, d));
        done[t] = done[u] = 1;
        now++;
        break;
      }
    }
    flips += now;
    if (now == 0) break;
  }
  return flips;
}

}  // namespace

TEST_CASE("flipShape's later passes, only the triangles beside the last one's flips visited, as passes over every "
  "triangle: jittered grids with random diagonals, a better that says yes to a third of the flips at random") {
  for (unsigned seed = 1; seed <= 6; seed++) {
    unsigned r = seed * 2654435761u;
    auto next = [&r] { return (r = r * 1664525u + 1013904223u) >> 8; };
    const int n = 9;
    auto jitter = [&next] { return 0.3 * (next() % 1000 / 1000.0 - 0.5); };
    std::vector<Vec2> uv;
    for (int i = 0; i <= n; i++)
      for (int j = 0; j <= n; j++) {
        const double x = i + jitter();
        uv.push_back({x, j + jitter()});
      }
    std::vector<int32_t> T;
    for (int32_t i = 0; i < n; i++)
      for (int32_t j = 0; j < n; j++) {
        const int32_t a = i * (n + 1) + j, b = a + n + 1, c = b + 1, d = a + 1;
        if (next() % 2) T.insert(T.end(), {a, b, c, a, c, d});
        else T.insert(T.end(), {a, b, d, b, c, d});
      }
    REQUIRE(counterclockwise(uv, T));
    // (Symmetric in the old diagonal's ends and in the new one's: the same answer from either triangle.)
    auto better = [seed](int32_t a, int32_t b, int32_t c, int32_t d) {
      const uint64_t h = (uint64_t(std::min(a, b)) * 1000003u + uint64_t(std::max(a, b))) * 1000033u +
        uint64_t(std::min(c, d)) * 1009u + uint64_t(std::max(c, d)) + seed;
      return (h * 0x9e3779b97f4a7c15ull >> 33) % 3 == 0;
    };
    for (int passes : {1, 2, 3, 5}) {
      std::vector<int32_t> mine = T, theirs = T, rejected;
      const std::set<std::pair<int32_t, int32_t>> none;
      const int flips = flipShape(uv, mine, rejected, none, [](int32_t, int32_t, int32_t) { return false; }, better,
        passes, 0);
      CHECK_EQ(flips, everyPass(uv, theirs, better, passes));
      CHECK(mine == theirs);
      if (passes > 1) CHECK(flips > 0);
    }
  }
}

TEST_CASE("flipShape: a side flipped where better holds, both new triangles counterclockwise, the indices' triangles "
  "rewritten in place, each named in flipped; nothing where better doesn't") {
  Strip s(1);
  std::vector<int32_t> flipped;
  // (The square's diagonal 0-3 to 1-2: better says yes only to that side, from that diagonal.)
  auto toOther = [](int32_t a, int32_t b, int32_t, int32_t) { return std::min(a, b) == 0 && std::max(a, b) == 3; };
  CHECK_EQ(s.run(toOther, 8, 0, &flipped), 1);
  CHECK(hasEdge(s.T, 1, 2));
  CHECK(!hasEdge(s.T, 0, 3));
  CHECK(counterclockwise(s.uv, s.T));
  CHECK_EQ(s.T.size(), 6u);
  CHECK(flipped == (std::vector<int32_t>{0, 1}));
  for (auto [a, b] : s.fixed) CHECK(hasEdge(s.T, a, b));
  Strip n(1);
  CHECK_EQ(n.run([](int32_t, int32_t, int32_t, int32_t) { return false; }, 8, 0), 0);
  CHECK(hasEdge(n.T, 0, 3));
}

TEST_CASE("flipShape: no flip of a fixed side, beside a barred triangle, where the quadrilateral isn't convex, or "
  "with no passes") {
  auto always = [](int32_t, int32_t, int32_t, int32_t) { return true; };
  {
    Strip s(1);
    s.fixed.insert({0, 3});
    CHECK_EQ(s.run(always, 8, 0), 0);
  }
  for (int32_t corner : {0, 3}) {
    Strip s(1);
    auto barred = [corner](int32_t a, int32_t b, int32_t c) { return a == corner || b == corner || c == corner; };
    // (Every triangle has 0 and 3: both barred, either way round.)
    CHECK_EQ(s.run(always, 8, 0, nullptr, barred), 0);
  }
  {
    Strip s(1);
    s.uv[0] = {0.7, 0.7};  // (reflex at 0: the new diagonal 1-2 passes outside the quadrilateral)
    REQUIRE(counterclockwise(s.uv, s.T));
    CHECK_EQ(s.run(always, 8, 0), 0);
  }
  {
    Strip s(1);
    CHECK_EQ(s.run(always, 0, 0), 0);
  }
}

TEST_CASE("flipShape: a triangle flipped once a pass; passes to maxPasses, or ending after one flipping fewer than "
  "tail x the triangles; a refused one leaving rejected") {
  auto always = [](int32_t, int32_t, int32_t, int32_t) { return true; };
  // (better always: each square's diagonal flips back and forth, once a pass.)
  for (int passes : {1, 2, 3}) {
    Strip s(4);
    CHECK_EQ(s.run(always, passes, 0), 4 * passes);
    CHECK(counterclockwise(s.uv, s.T));
    CHECK_EQ(hasEdge(s.T, 0, 3), passes % 2 == 0);
  }
  {
    // 4 flips of 8 triangles: ends at once under a tail of 0.6, goes on under 0.5.
    Strip s(4);
    CHECK_EQ(s.run(always, 3, 0.6), 4);
    Strip t(4);
    CHECK_EQ(t.run(always, 3, 0.5), 12);
  }
  {
    Strip s(2);
    s.rejected = {1, 3};
    auto first = [](int32_t a, int32_t b, int32_t, int32_t) { return std::min(a, b) == 0 && std::max(a, b) == 3; };
    CHECK_EQ(s.run(first, 8, 0), 1);
    CHECK(s.rejected == (std::vector<int32_t>{3}));
  }
}

TEST_CASE("flipShape: a pentagon's fan, its middle triangle beside both others, flipped once in a pass; and no flip "
  "with a neighbour wound the other way") {
  // (Corners 0 to 4 round a regular pentagon, the fan (0, 1, 2), (0, 2, 3), (0, 3, 4); its sides 0-2 and 0-3 free.)
  std::vector<Vec2> uv;
  for (int k = 0; k < 5; k++) uv.push_back({std::cos(2 * M_PI * k / 5), std::sin(2 * M_PI * k / 5)});
  std::set<std::pair<int32_t, int32_t>> fixed{{0, 1}, {1, 2}, {2, 3}, {3, 4}, {0, 4}};
  auto always = [](int32_t, int32_t, int32_t, int32_t) { return true; };
  auto none = [](int32_t, int32_t, int32_t) { return false; };
  std::vector<int32_t> T{0, 1, 2, 0, 2, 3, 0, 3, 4}, rejected;
  REQUIRE(counterclockwise(uv, T));
  CHECK_EQ(flipShape(uv, T, rejected, fixed, none, always, 1, 0), 1);
  CHECK(counterclockwise(uv, T));
  // A unit square's (0, 1, 2) beside (0, 3, 2), clockwise: the side 0-2 runs 2 -> 0 in both.
  std::vector<Vec2> sq{{0, 0}, {1, 0}, {1, 1}, {0, 1}};
  std::vector<int32_t> W{0, 1, 2, 0, 3, 2};
  CHECK_EQ(flipShape(sq, W, rejected, {{0, 1}, {1, 2}, {2, 3}, {0, 3}}, none, always, 8, 0), 0);
  CHECK(W == (std::vector<int32_t>{0, 1, 2, 0, 3, 2}));
}

namespace {

/** Whether the triangle's corners are, as a set, these. */
bool is(int32_t a, int32_t b, int32_t c, std::vector<int32_t> want) {
  std::vector<int32_t> s{a, b, c};
  std::sort(s.begin(), s.end()), std::sort(want.begin(), want.end());
  return s == want;
}

/**
 * The hexagon's fan for collapseNeedles: (0, 1, 2) the needle, turned; the ring's edges fixed, the centre alone
 * movable; edge lengths by `len`, (0, 1) the shortest, then (0, 2).
 */
struct Needles {
  Hexagon h;
  std::vector<char> dead;
  std::set<std::pair<int32_t, int32_t>> fixed;
  PointPredicate movable = [](int32_t v) { return v == 0; };
  std::function<double(int32_t, int32_t)> len = [](int32_t a, int32_t b) {
    const int32_t lo = std::min(a, b), hi = std::max(a, b);
    return lo == 0 && hi == 1 ? 1.0 : lo == 0 && hi == 2 ? 2.0 : 5.0;
  };
  TrianglePredicate needle = [](int32_t a, int32_t b, int32_t c) { return is(a, b, c, {0, 1, 2}); };
  TrianglePredicate turned = [](int32_t a, int32_t b, int32_t c) { return is(a, b, c, {0, 1, 2}); };
  TrianglePredicate refused = [](int32_t, int32_t, int32_t) { return false; };
  TrianglePredicate holds = [](int32_t, int32_t, int32_t) { return true; };
  Needles() {
    for (int32_t i = 1; i <= 6; i++) fixed.insert({std::min(i, i % 6 + 1), std::max(i, i % 6 + 1)});
  }
  int run(int sweeps = 4) {
    return collapseNeedles(h.uv, h.T, h.T.size() / 3, dead, fixed, movable, len, needle, turned, refused, holds,
      sweeps);
  }
  /** The live triangles' corners. */
  std::vector<int32_t> live() const {
    std::vector<int32_t> out;
    for (size_t t = 0; t < h.T.size() / 3; t++)
      if (!dead[t]) out.insert(out.end(), h.T.begin() + 3 * t, h.T.begin() + 3 * t + 3);
    return out;
  }
};
}  // namespace

TEST_CASE("collapseNeedles: the needle's shortest edge collapsed, its movable end onto the other; the two triangles "
  "at both marked dead, the rest taking it in place, none folding") {
  Needles n;
  CHECK_EQ(n.run(), 1);
  CHECK(n.dead == (std::vector<char>{1, 0, 0, 0, 0, 1}));
  const std::vector<int32_t> l = n.live();
  CHECK(std::find(l.begin(), l.end(), 0) == l.end());
  CHECK(counterclockwise(n.h.uv, l));
  for (size_t t = 1; t < 5; t++) CHECK(is(n.h.T[3 * t], n.h.T[3 * t + 1], n.h.T[3 * t + 2], {1, int32_t(t + 1),
    int32_t(t + 2)}));
}

TEST_CASE("collapseNeedles: a fixed shortest edge skipped for the next; none where no end is movable") {
  {
    Needles n;
    n.fixed.insert({0, 1});
    CHECK_EQ(n.run(), 1);
    // (Onto 2: (0, 1, 2) and (0, 2, 3) dead.)
    CHECK(n.dead == (std::vector<char>{1, 1, 0, 0, 0, 0}));
  }
  {
    Needles n;
    n.movable = [](int32_t) { return false; };
    const std::vector<int32_t> before = n.h.T;
    CHECK_EQ(n.run(), 0);
    CHECK(n.h.T == before);
  }
}

TEST_CASE("collapseNeedles: undone where a triangle would fold in (u, v), the link isn't two points, one of the "
  "point's triangles after fails `holds`, as many are turned as before, or more are refused") {
  auto unchanged = [](Needles& n) {
    const std::vector<int32_t> before = n.h.T;
    CHECK_EQ(n.run(), 0);
    CHECK(n.h.T == before);
    CHECK(std::count(n.dead.begin(), n.dead.end(), 1) == 0);
  };
  {
    Needles n;
    n.h.uv[2] = {10.2, 10.3};  // ((1, 2, 3) would turn clockwise collapsing onto 1)
    n.fixed.insert({0, 2});  // (the needle's other edge from 0: only (0, 1) tried)
    REQUIRE(counterclockwise(n.h.uv, n.h.T));
    unchanged(n);
  }
  {
    Needles n;
    n.h.uv.push_back({13, 13});
    n.h.T.insert(n.h.T.end(), {1, 3, 7});  // (3 a neighbour of 1 besides: the collapse would join two sheets)
    n.fixed.insert({0, 2});  // (the needle's other edge from 0: only (0, 1) tried)
    unchanged(n);
  }
  {
    Needles n;
    n.holds = [](int32_t a, int32_t b, int32_t c) { return !is(a, b, c, {1, 3, 4}) && !is(a, b, c, {2, 3, 4}); };
    unchanged(n);
  }
  {
    Needles n;
    // (A triangle the collapse makes, and the one it'd make onto 2, turned: as many turned after as before.)
    n.turned = [](int32_t a, int32_t b, int32_t c) {
      return is(a, b, c, {0, 1, 2}) || is(a, b, c, {1, 3, 4}) || is(a, b, c, {2, 3, 4});
    };
    unchanged(n);
  }
  {
    Needles n;
    n.refused = [](int32_t a, int32_t b, int32_t c) { return is(a, b, c, {1, 3, 4}) || is(a, b, c, {2, 3, 4}); };
    unchanged(n);
  }
}

TEST_CASE("collapseNeedles: undone where the edge has one triangle, though its ends share two neighbours") {
  Needles n;
  n.h.T.resize(15);  // ((0, 6, 1) gone: (0, 1) on the mesh's edge)
  n.h.uv.push_back({12, 10.5});
  n.h.T.insert(n.h.T.end(), {1, 7, 6});  // (6 a neighbour of 1 again: 2 and 6 common to 0 and 1)
  n.fixed.insert({0, 2});
  const std::vector<int32_t> before = n.h.T;
  CHECK_EQ(n.run(), 0);
  CHECK(n.h.T == before);
}

TEST_CASE("collapseNeedles: a needle that a collapse makes, before it in index order, collapsed in the next sweep") {
  // (0 onto 6 first, from the needle (0, 6, 1): (0, 1, 2) becomes the needle (6, 1, 2), whose (2, 6) then goes.)
  auto run = [](int sweeps) {
    Needles n;
    n.movable = [](int32_t v) { return v == 0 || v == 2; };
    n.len = [](int32_t a, int32_t b) {
      const int32_t lo = std::min(a, b), hi = std::max(a, b);
      return (lo == 0 && hi == 6) || (lo == 2 && hi == 6) ? 1.0 : 5.0;
    };
    n.needle = [](int32_t a, int32_t b, int32_t c) { return is(a, b, c, {0, 6, 1}) || is(a, b, c, {6, 1, 2}); };
    n.turned = [](int32_t a, int32_t b, int32_t c) {
      return is(a, b, c, {0, 6, 1}) || is(a, b, c, {0, 5, 6}) || is(a, b, c, {6, 1, 2});
    };
    return n.run(sweeps);
  };
  CHECK_EQ(run(1), 1);
  CHECK_EQ(run(4), 2);
}

TEST_CASE("isNeedle: thinner than the floor, the normals agreeing, the facet against all three") {
  // (Counterclockwise from +z, so the facet faces +z; the corners' normals -z.)
  const Vec3 p[3] = {{0, 0, 0}, {10, 0, 0}, {5, 0.01, 0}}, down{0, 0, -1};
  const Vec3 n[3] = {down, down, down};
  CHECK(isNeedle(p, n, 0.02));
  CHECK(!isNeedle(p, n, 0.005));
  const Vec3 up[3] = {{0, 0, 1}, {0, 0, 1}, {0, 0, 1}};
  CHECK(!isNeedle(p, up, 0.02));
  const Vec3 apart[3] = {down, {0, 0.6, -0.8}, {0, -0.6, -0.8}};  // (the last two's dot 0.28)
  CHECK(!isNeedle(p, apart, 0.02));
  const Vec3 one[3] = {down, down, {0, 0, 1}};
  CHECK(!isNeedle(p, one, 0.02));
  const Vec3 point[3] = {{1, 1, 1}, {1, 1, 1}, {1, 1, 1}};
  CHECK(!isNeedle(point, n, 0.02));
}

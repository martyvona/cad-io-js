// flip.h's rule.
#include "flip.h"

#include <array>

#include <algorithm>
#include <cmath>
#include <map>

namespace tesskerne {

int flipTurned(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& T, std::vector<int32_t>& rejected,
  const std::set<std::pair<int32_t, int32_t>>& fixed, const TrianglePredicate& turned,
  const TrianglePredicate& accepted, const TrianglePredicate& barred) {
  const size_t nt = T.size() / 3;
  std::vector<size_t> candidates;
  for (size_t t = 0; t < nt; t++)
    if (turned(T[3 * t], T[3 * t + 1], T[3 * t + 2])) candidates.push_back(t);
  if (candidates.empty()) return 0;
  auto key = [](int32_t a, int32_t b) { return std::pair<int32_t, int32_t>{std::min(a, b), std::max(a, b)}; };
  std::set<size_t> refused(rejected.begin(), rejected.end());
  // Each edge's triangles.
  std::map<std::pair<int32_t, int32_t>, std::vector<size_t>> by;
  for (size_t t = 0; t < nt; t++)
    for (int k = 0; k < 3; k++) by[key(T[3 * t + k], T[3 * t + (k + 1) % 3])].push_back(t);
  auto usable = [&](size_t t) { return !barred(T[3 * t], T[3 * t + 1], T[3 * t + 2]); };
  auto area2 = [&](int32_t a, int32_t b, int32_t c) {
    const cadgeom::Vec2 p = uv[a], q = uv[b], r = uv[c];
    return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  };
  int flips = 0;
  for (size_t t : candidates) {
    const int32_t v[3] = {T[3 * t], T[3 * t + 1], T[3 * t + 2]};
    // (Still turned: a flip before may have rewritten it.)
    if (!usable(t) || !turned(v[0], v[1], v[2])) continue;
    for (int k = 0; k < 3; k++) {
      // The edge (a, b), c opposite; the neighbour (b, a, d) across it: (a, b) becomes (c, d).
      const int32_t a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
      const auto e = key(a, b);
      if (fixed.count(e)) continue;
      auto it = by.find(e);
      if (it == by.end() || it->second.size() != 2) continue;
      const size_t u = it->second[0] == t ? it->second[1] : it->second[0];
      if (!usable(u)) continue;
      int32_t d = -1;
      for (int j = 0; j < 3; j++)
        if (T[3 * u + j] != a && T[3 * u + j] != b) d = T[3 * u + j];
      if (d < 0 || by.count(key(c, d))) continue;
      if (!(area2(c, a, d) > 0) || !(area2(c, d, b) > 0)) continue;
      if (turned(c, a, d) || turned(c, d, b) || !accepted(c, a, d) || !accepted(c, d, b)) continue;
      for (const auto& old : {key(b, c), key(c, a)}) {
        auto& w = by[old];
        w.erase(std::remove(w.begin(), w.end(), t), w.end());
      }
      for (const auto& old : {key(b, d), key(d, a)}) {
        auto& w = by[old];
        w.erase(std::remove(w.begin(), w.end(), u), w.end());
      }
      by.erase(e);
      T[3 * t] = c, T[3 * t + 1] = a, T[3 * t + 2] = d;
      T[3 * u] = c, T[3 * u + 1] = d, T[3 * u + 2] = b;
      for (const auto& now : {key(c, a), key(a, d), key(d, c)}) by[now].push_back(t);
      for (const auto& now : {key(d, b), key(b, c)}) by[now].push_back(u);
      by[key(c, d)].push_back(u);
      if (refused.erase(t) + refused.erase(u)) rejected.assign(refused.begin(), refused.end());
      flips++;
      break;
    }
  }
  return flips;
}

int flipShape(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& T, std::vector<int32_t>& rejected,
  const std::set<std::pair<int32_t, int32_t>>& fixed, const TrianglePredicate& barred, const FlipBetter& better,
  int maxPasses, double tail, std::vector<int32_t>* flipped) {
  const size_t nt = T.size() / 3;
  auto key = [](int32_t a, int32_t b) { return std::pair<int32_t, int32_t>{std::min(a, b), std::max(a, b)}; };
  std::set<size_t> refused(rejected.begin(), rejected.end());
  std::map<std::pair<int32_t, int32_t>, std::vector<size_t>> by;
  for (size_t t = 0; t < nt; t++)
    for (int k = 0; k < 3; k++) by[key(T[3 * t + k], T[3 * t + (k + 1) % 3])].push_back(t);
  auto area2 = [&](int32_t a, int32_t b, int32_t c) {
    const cadgeom::Vec2 p = uv[a], q = uv[b], r = uv[c];
    return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  };
  std::vector<char> touched(nt, 0);
  std::vector<size_t> visit(nt), changed;
  for (size_t t = 0; t < nt; t++) visit[t] = t;
  int flips = 0;
  for (int pass = 0; pass < maxPasses; pass++) {
    std::vector<char> done(nt, 0);
    changed.clear();
    int now = 0;
    for (size_t t : visit) {
      if (done[t]) continue;
      for (int k = 0; k < 3; k++) {
        // The side (a, b), c opposite; the neighbour (b, a, d) across it: (a, b) becomes (c, d).
        const int32_t a = T[3 * t + k], b = T[3 * t + (k + 1) % 3], c = T[3 * t + (k + 2) % 3];
        const auto e = key(a, b);
        if (fixed.count(e)) continue;
        auto it = by.find(e);
        if (it == by.end() || it->second.size() != 2) continue;
        const size_t u = it->second[0] == t ? it->second[1] : it->second[0];
        if (done[u]) continue;
        int32_t d = -1;
        for (int j = 0; j < 3; j++)
          if (T[3 * u + j] != a && T[3 * u + j] != b) d = T[3 * u + j];
        // (The neighbour runs b -> a: the two wound alike.)
        bool alike = false;
        for (int j = 0; j < 3; j++) alike = alike || (T[3 * u + j] == b && T[3 * u + (j + 1) % 3] == a);
        if (d < 0 || !alike || by.count(key(c, d))) continue;
        if (barred(a, b, c) || barred(T[3 * u], T[3 * u + 1], T[3 * u + 2])) continue;
        if (!(area2(c, a, d) > 0) || !(area2(c, d, b) > 0) || !better(a, b, c, d)) continue;
        for (const auto& old : {key(b, c), key(c, a)}) {
          auto& w = by[old];
          w.erase(std::remove(w.begin(), w.end(), t), w.end());
        }
        for (const auto& old : {key(b, d), key(d, a)}) {
          auto& w = by[old];
          w.erase(std::remove(w.begin(), w.end(), u), w.end());
        }
        by.erase(e);
        T[3 * t] = c, T[3 * t + 1] = a, T[3 * t + 2] = d;
        T[3 * u] = c, T[3 * u + 1] = d, T[3 * u + 2] = b;
        for (const auto& w : {key(c, a), key(a, d), key(d, c)}) by[w].push_back(t);
        for (const auto& w : {key(d, b), key(b, c)}) by[w].push_back(u);
        by[key(c, d)].push_back(u);
        if (refused.erase(t) + refused.erase(u)) rejected.assign(refused.begin(), refused.end());
        done[t] = done[u] = touched[t] = touched[u] = 1;
        changed.push_back(t), changed.push_back(u);
        now++;
        break;
      }
    }
    flips += now;
    if (now == 0 || now < tail * static_cast<double>(nt)) break;
    // (The next pass: the triangles rewritten and their neighbours across each side, as the mesh now stands.)
    std::vector<char> next(nt, 0);
    for (size_t t : changed) {
      next[t] = 1;
      for (int k = 0; k < 3; k++) {
        auto it = by.find(key(T[3 * t + k], T[3 * t + (k + 1) % 3]));
        if (it != by.end())
          for (size_t w : it->second) next[w] = 1;
      }
    }
    visit.clear();
    for (size_t t = 0; t < nt; t++)
      if (next[t]) visit.push_back(t);
  }
  if (flipped)
    for (size_t t = 0; t < nt; t++)
      if (touched[t]) flipped->push_back(static_cast<int32_t>(t));
  return flips;
}

std::vector<size_t> sectorKeep(double ta, const std::vector<double>& th, double tb, double minTurn) {
  auto wrap = [](double t) {
    while (t > M_PI) t -= 2 * M_PI;
    while (t <= -M_PI) t += 2 * M_PI;
    return t;
  };
  std::vector<size_t> all(th.size());
  for (size_t j = 0; j < th.size(); j++) all[j] = j;
  if (th.empty()) return all;
  double total = wrap(th.front() - ta) + wrap(tb - th.back());
  for (size_t j = 0; j + 1 < th.size(); j++) total += wrap(th[j + 1] - th[j]);
  if (total == 0) return all;
  const double sigma = total > 0 ? 1 : -1;
  std::vector<size_t> kept;
  double turn = 0, last = 0;
  for (size_t j = 0; j < th.size(); j++) {
    turn += wrap(th[j] - (j ? th[j - 1] : ta));
    if (sigma * (turn - last) > minTurn && sigma * (total - turn) > minTurn) kept.push_back(j), last = turn;
  }
  return kept;
}

int foldedEdges(const std::vector<int32_t>& T, const std::vector<int32_t>& weld, const std::vector<char>& near) {
  std::map<std::pair<int32_t, int32_t>, int> uses;
  std::set<std::pair<int32_t, int32_t>> tried;
  for (size_t t = 0; t + 2 < T.size(); t += 3)
    for (int k = 0; k < 3; k++) {
      const int32_t a = T[t + k], b = T[t + (k + 1) % 3];
      if (weld[a] == weld[b]) continue;
      uses[{weld[a], weld[b]}]++;
      if (near[a] || near[b]) tried.insert({std::min(weld[a], weld[b]), std::max(weld[a], weld[b])});
    }
  int folded = 0;
  for (auto [a, b] : tried) {
    auto ab = uses.find({a, b}), ba = uses.find({b, a});
    const int n1 = ab == uses.end() ? 0 : ab->second, n2 = ba == uses.end() ? 0 : ba->second;
    folded += n1 >= 2 || n2 >= 2;
  }
  return folded;
}

bool collapseVertex(const UvOf& uv, std::vector<int32_t>& T, int32_t C, int32_t E,
  const std::set<std::pair<int32_t, int32_t>>& fixed, std::vector<size_t>& gone) {
  gone.clear();
  for (auto [a, b] : fixed)
    if (a == C || b == C) return false;
  cadgeom::Vec2 uC, uE;
  if (!uv(C, uC) || !uv(E, uE)) return false;
  std::vector<size_t> atC;
  std::set<int32_t> nC, nE;
  for (size_t t = 0; t + 2 < T.size(); t += 3) {
    const bool hasC = T[t] == C || T[t + 1] == C || T[t + 2] == C;
    const bool hasE = T[t] == E || T[t + 1] == E || T[t + 2] == E;
    if (hasC) atC.push_back(t / 3);
    for (int k = 0; k < 3; k++) {
      if (hasC) nC.insert(T[t + k]);
      if (hasE) nE.insert(T[t + k]);
    }
  }
  int common = 0;
  for (int32_t x : nC)
    if (x != C && x != E && nE.count(x)) common++;
  if (common != 2) return false;
  // (Twice the signed area in (u, v), C at `at`.)
  auto area2 = [&](size_t t, cadgeom::Vec2 at, bool& known) {
    cadgeom::Vec2 p[3];
    for (int k = 0; k < 3; k++) {
      if (T[3 * t + k] == C) p[k] = at;
      else if (!uv(T[3 * t + k], p[k])) known = false;
    }
    return (p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[1].y - p[0].y) * (p[2].x - p[0].x);
  };
  std::vector<size_t> kept;
  for (size_t t : atC) {
    if (T[3 * t] == E || T[3 * t + 1] == E || T[3 * t + 2] == E) {
      gone.push_back(t);
      continue;
    }
    bool known = true;
    const double before = area2(t, uC, known), after = area2(t, uE, known);
    if (!known || !(before * after > 0)) return gone.clear(), false;
    kept.push_back(t);
  }
  if (gone.size() != 2) return gone.clear(), false;
  for (size_t t : kept)
    for (int k = 0; k < 3; k++)
      if (T[3 * t + k] == C) T[3 * t + k] = E;
  std::sort(gone.rbegin(), gone.rend());
  return true;
}

int windingFaults(const std::vector<int32_t>& T, const std::vector<int32_t>& weld) {
  std::map<std::pair<int32_t, int32_t>, int> uses;
  for (size_t t = 0; t + 2 < T.size(); t += 3) {
    const int32_t a = weld[T[t]], b = weld[T[t + 1]], c = weld[T[t + 2]];
    if (a == b || b == c || c == a) continue;
    uses[{a, b}]++, uses[{b, c}]++, uses[{c, a}]++;
  }
  int faults = 0;
  for (const auto& [e, n] : uses) {
    if (e.first > e.second) continue;
    auto back = uses.find({e.second, e.first});
    const int m = back == uses.end() ? 0 : back->second;
    faults += n >= 2 || m >= 2;
  }
  for (const auto& [e, n] : uses)
    if (e.first > e.second && !uses.count({e.second, e.first})) faults += n >= 2;
  return faults;
}

bool isNeedle(const cadgeom::Vec3 p[3], const cadgeom::Vec3 n[3], double floor) {
  const cadgeom::Vec3 g = cross(p[1] - p[0], p[2] - p[0]);
  const double longest = std::max({norm(p[1] - p[0]), norm(p[2] - p[1]), norm(p[0] - p[2])});
  return longest > 0 && norm(g) / longest <= floor && dot(n[0], n[1]) > 0.9 && dot(n[1], n[2]) > 0.9 &&
    dot(n[0], n[2]) > 0.9 && dot(g, n[0]) < 0 && dot(g, n[1]) < 0 && dot(g, n[2]) < 0;
}

int collapseNeedles(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& triangles, size_t count,
  std::vector<char>& dead, const std::set<std::pair<int32_t, int32_t>>& fixed, const PointPredicate& movable,
  const std::function<double(int32_t, int32_t)>& length, const TrianglePredicate& needle,
  const TrianglePredicate& turned, const TrianglePredicate& refused, const TrianglePredicate& holds, int sweeps) {
  const size_t np = uv.size();
  dead.resize(count, 0);
  std::vector<std::vector<size_t>> at(np);
  for (size_t t = 0; t < count; t++)
    for (int k = 0; k < 3; k++)
      if (static_cast<size_t>(triangles[3 * t + k]) < np) at[triangles[3 * t + k]].push_back(t);
  auto key = [](int32_t a, int32_t b) { return std::pair<int32_t, int32_t>{std::min(a, b), std::max(a, b)}; };
  auto has = [&](size_t t, int32_t v) {
    return triangles[3 * t] == v || triangles[3 * t + 1] == v || triangles[3 * t + 2] == v;
  };
  auto live = [&](int32_t v) {
    std::vector<size_t> out;
    for (size_t t : at[v])
      if (!dead[t] && has(t, v) && std::find(out.begin(), out.end(), t) == out.end()) out.push_back(t);
    return out;
  };
  auto area = [&](const int32_t v[3]) {
    const cadgeom::Vec2 a = uv[v[0]], b = uv[v[1]], c = uv[v[2]];
    return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  };
  auto count3 = [&](const std::vector<size_t>& ts, const TrianglePredicate& p) {
    int n = 0;
    for (size_t t : ts) n += p(triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]);
    return n;
  };
  auto collapse = [&](int32_t C, int32_t E) {
    const std::vector<size_t> atC = live(C), atE = live(E);
    std::vector<size_t> both, keep;
    for (size_t t : atC) (has(t, E) ? both : keep).push_back(t);
    if (both.size() != 2) return false;
    std::set<int32_t> nc, ne;
    for (size_t t : atC) for (int k = 0; k < 3; k++) nc.insert(triangles[3 * t + k]);
    for (size_t t : atE) for (int k = 0; k < 3; k++) ne.insert(triangles[3 * t + k]);
    int common = 0;
    for (int32_t x : nc) common += x != C && x != E && ne.count(x);
    if (common != 2) return false;
    for (size_t t : keep) {
      int32_t v[3] = {triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]};
      const double before = area(v);
      for (int32_t& x : v) x = x == C ? E : x;
      if (!(before * area(v) > 0)) return false;
    }
    const int turnedBefore = count3(atC, turned), refusedBefore = count3(atC, refused);
    std::vector<std::array<int32_t, 3>> was;
    for (size_t t : keep) was.push_back({triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]});
    for (size_t t : keep) for (int k = 0; k < 3; k++) if (triangles[3 * t + k] == C) triangles[3 * t + k] = E;
    if (count3(keep, holds) != static_cast<int>(keep.size()) || count3(keep, turned) >= turnedBefore ||
      count3(keep, refused) > refusedBefore) {
      for (size_t i = 0; i < keep.size(); i++)
        for (int k = 0; k < 3; k++) triangles[3 * keep[i] + k] = was[i][k];
      return false;
    }
    for (size_t t : both) dead[t] = 1;
    for (size_t t : keep) at[E].push_back(t);
    return true;
  };
  int done = 0;
  // (Swept again while a sweep collapses any: a needle left in a fan another's collapse mended tried again.)
  for (int sweep = 0, before = -1; sweep < sweeps && done != before; sweep++) {
    before = done;
    for (size_t t = 0; t < count; t++) {
      if (dead[t] || !needle(triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2])) continue;
      const int32_t v[3] = {triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]};
      int order[3] = {0, 1, 2};
      std::sort(order, order + 3,
        [&](int i, int j) { return length(v[i], v[(i + 1) % 3]) < length(v[j], v[(j + 1) % 3]); });
      for (int i : order) {
        const int32_t a = v[i], b = v[(i + 1) % 3];
        if (fixed.count(key(a, b))) continue;
        if ((movable(a) && collapse(a, b)) || (movable(b) && collapse(b, a))) {
          done++;
          break;
        }
      }
    }
  }
  return done;
}

}  // namespace tesskerne

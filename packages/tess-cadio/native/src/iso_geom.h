// What an edge or a cut is sampled on (Geom), and a surface's iso-line or leaning line in (u, v) as one (IsoGeom, a
// face's cut): internal to edges.cpp, here for its tests.
#pragma once

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

#include "cad_geom/surface.h"

namespace tesscadio::detail {

using cadgeom::Range;
using cadgeom::Status;
using cadgeom::Surface;
using cadgeom::SurfacePoint;
using cadgeom::Vec2;
using cadgeom::Vec3;

/** What an edge is sampled on: its parameter to a 3D point, with bounds on its derivatives over a range. */
struct Geom {
  virtual ~Geom() = default;
  virtual Vec3 at(double t) const = 0;
  virtual Vec3 d1(double t) const = 0;
  /** An upper bound on |C^(order)| over [a, b] (order 1 or 2); infinity where none. */
  virtual double bound(double a, double b, int order) const = 0;
  /** The less smooth parameters inside (a, b), sorted. */
  virtual void breaks(double a, double b, std::vector<double>& out) const = 0;
  /** Whether the speed vanishes somewhere in [a, b] (the angle can't be bounded there). */
  virtual bool singular(double a, double b) const = 0;
};

/**
 * A surface's iso-line (a cut): coordinate `free` runs as the parameter t, the other fixed at `fixed`; with a shear,
 * a straight line in (u, v) instead, the other coordinate fixed + shear (t - t0) (a cut leaning with a thread's helix).
 */
struct IsoGeom : Geom {
  const Surface& s;
  int free;
  double fixed, shear = 0, t0 = 0;
  IsoGeom(const Surface& surface, int f, double x, double k = 0, double from = 0)
    : s(surface), free(f), fixed(x), shear(k), t0(from) {}
  double other(double t) const { return fixed + shear * (t - t0); }
  Vec2 uv(double t) const { return free == 1 ? Vec2{other(t), t} : Vec2{t, other(t)}; }
  Vec3 at(double t) const override {
    SurfacePoint p;
    Vec2 q = uv(t);
    s.eval(q.x, q.y, 0, p);
    return p.p;
  }
  Vec3 d1(double t) const override {
    SurfacePoint p;
    Vec2 q = uv(t);
    s.eval(q.x, q.y, 1, p);
    return free == 1 ? p.dv + shear * p.du : p.du + shear * p.dv;
  }
  // (|C'| <= |S_free| + |k| |S_other|; |C''| <= |S_ff| + 2 |k| |S_uv| + k^2 |S_oo|, over the box the span sweeps.)
  double bound(double a, double b, int order) const override {
    const double x0 = other(a), x1 = other(b);
    Range rf{a, b}, rx{std::min(x0, x1), std::max(x0, x1)};
    constexpr double inf = std::numeric_limits<double>::infinity();
    double o[3] = {inf, inf, inf};
    if (s.derivBound(free == 1 ? rx : rf, free == 1 ? rf : rx, order, o) == Status::ok) {
      const double k = std::fabs(shear);
      double m = order == 1 ? o[free] + (k > 0 ? k * o[1 - free] : 0)
        : (free == 1 ? o[2] + (k > 0 ? 2 * k * o[1] + k * k * o[0] : 0)
                     : o[0] + (k > 0 ? 2 * k * o[1] + k * k * o[2] : 0));
      if (std::isfinite(m)) return m;
    }
    return std::numeric_limits<double>::infinity();
  }
  // (The surface's breaks in the free coordinate, and with a shear the other's, where the line crosses them.)
  void breaks(double a, double b, std::vector<double>& out) const override {
    std::vector<double> us, vs;
    const double x0 = other(a), x1 = other(b);
    Range rf{a, b}, rx{std::min(x0, x1), std::max(x0, x1)};
    s.breaks(free == 1 ? rx : rf, free == 1 ? rf : rx, us, vs);
    for (double x : free == 1 ? vs : us)
      if (x > a && x < b) out.push_back(x);
    if (shear != 0) {
      for (double x : free == 1 ? us : vs) {
        const double t = t0 + (x - fixed) / shear;
        if (t > a && t < b) out.push_back(t);
      }
      std::sort(out.begin(), out.end());
    }
  }
  bool singular(double, double) const override { return false; }
};

}  // namespace tesscadio::detail

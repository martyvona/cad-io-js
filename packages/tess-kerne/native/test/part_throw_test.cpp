// A face whose meshing throws (part.cpp's meshFace: std::bad_alloc where WebAssembly's 4 GB or the host's memory
// runs out, or any std::exception) fails alone: its cause says why, its mesh is empty, and nothing of its meshing
// reaches the part (the splits it asked before throwing). This binary's operator new throws at the k-th allocation
// of one face's first meshing (the face told by PartOptions::progress, which each meshing calls first), k over a
// range reaching every step of it; and a part whose output's assembly throws (tess_kerne_api.cpp's tc_tessellate)
// failed whole, with the cause, the module meshing the next call as before.
#include <cstdlib>
#include <new>
#include <stdexcept>

#include "part_common.h"

extern "C" {
int tc_tessellate(const uint8_t* data, int size, double linear, double angular, double ox, double oy, double oz,
  int wantEdges);
const char* tc_diag();
int tc_num_vertices();
int tc_num_indices();
}

namespace {

/** The face being meshed (PartOptions::progress's row, in the meshing phase), else -1. */
int current = -1;
/** The face to throw in, the allocation to throw at (counted from its first meshing's start), and what to throw. */
int target = -1;
long throwAt = 0, counted = 0;
int kind = 0;
/** Whether the target's first meshing has ended (another face's began): later meshings of it aren't counted. */
bool past = false;
/** Allocations of exactly this many bytes counted (0: none), the throwNth of them throwing std::bad_alloc (0: none). */
std::size_t sizeWatched = 0;
long sizeCount = 0, throwNth = 0;

void* allocate(std::size_t n) {
  if (sizeWatched && n == sizeWatched && ++sizeCount == throwNth) throw std::bad_alloc();
  if (target >= 0 && current == target && !past && ++counted == throwAt) {
    if (kind == 1) throw std::length_error("planted");
    if (kind == 2) throw std::runtime_error("planted");
    throw std::bad_alloc();
  }
  if (void* p = std::malloc(n ? n : 1)) return p;
  throw std::bad_alloc();
}

}  // namespace

void* operator new(std::size_t n) { return allocate(n); }
void* operator new[](std::size_t n) { return allocate(n); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }

namespace {

PartOptions throwOptions() {
  PartOptions o = options(0.05, 0.2);
  // (No capCheck bookkeeping, which is the part's, between a face's meshing and the next's; flipShape's tables made.)
  o.freezeCapped = false;
  o.flipShape = true;
  o.progress = [](const PartProgress& p) {
    const int now = p.phase == PartProgress::meshing ? p.row : -1;
    if (current == target && now != target && counted > 0) past = true;
    current = now;
  };
  return o;
}

struct Run {
  std::vector<FaceMesh> faces;
  int rounds = 0;
};

Run run(const cadgeom::Model& m, int f, long k, int what) {
  target = f, throwAt = k, counted = 0, kind = what, past = false, current = -1;
  Run out;
  {
    PartMesher pm(m, throwOptions());
    for (int g = 0; g < m.faces(); g++) out.faces.push_back(pm.face(g));
    out.rounds = pm.rounds();
  }
  target = -1;
  return out;
}

bool same(const FaceMesh& a, const FaceMesh& b) {
  auto eq = [](const std::vector<Vec3>& x, const std::vector<Vec3>& y) {
    return x.size() == y.size() && (x.empty() || std::memcmp(x.data(), y.data(), x.size() * sizeof(Vec3)) == 0);
  };
  return a.status == b.status && a.cause == b.cause && eq(a.points, b.points) && eq(a.normals, b.normals) &&
    a.triangles == b.triangles && a.rejected == b.rejected;
}

/**
 * Each face but the last of model `name`, its first meshing thrown into at its allocations 1 to 20, then 1.3 times
 * apart, and its last 40 (after its mesh is made and its splits asked; bad_alloc, length_error and runtime_error in
 * turn): the face failed with the cause for what was thrown, its
 * mesh empty, and every other face as in `reference`: meshed with nothing thrown (`clean`), or else as where the face
 * threw at its first allocation, before it could ask anything. Returns the throws made.
 */
int throwEach(const char* name, bool clean) {
  const cadgeom::Model m = load(name);
  CHECK(m.ok());
  const Run none = run(m, -1, 0, 0);
  int made = 0;
  for (int f = 0; f + 1 < m.faces(); f++) {
    CHECK(none.faces[f].status == cadgeom::Status::ok);
    // (Its first meshing's allocations, counted with nothing thrown.)
    run(m, f, -1, 0);
    const long total = counted;
    CHECK(total > 10);
    const Run reference = clean ? none : run(m, f, 1, 0);
    std::set<long> ks;
    for (long k = 1; k <= total; k = k < 20 ? k + 1 : static_cast<long>(k * 1.3)) ks.insert(k);
    for (long k = std::max(1L, total - 39); k <= total; k++) ks.insert(k);
    for (long k : ks) {
      const int what = static_cast<int>(k % 3);
      const Run got = run(m, f, k, what);
      const FaceMesh& F = got.faces[f];
      CHECK(F.status == cadgeom::Status::noConvergence);
      // (In WebAssembly the memory in use before its cap: "out of memory meshing it (... GiB ...; its cap".)
      const std::string want = what == 0 ? "out of memory meshing it (" :
        "its meshing stopped by an exception (planted; ";
      CHECK(F.cause.rfind(want, 0) == 0);
      CHECK(F.cause.find("its cap ") != std::string::npos);
      CHECK(F.points.empty() && F.normals.empty() && F.triangles.empty() && F.rejected.empty());
      for (int g = 0; g < m.faces(); g++)
        if (g != f) CHECK(same(got.faces[g], reference.faces[g]));
      made++;
    }
  }
  return made;
}

}  // namespace

TEST_CASE("a face whose meshing throws (out of memory, or any exception) fails alone, with its cause and no mesh; "
  "the cube's and the spheres' other faces meshed to the same bits as with nothing thrown") {
  CHECK(throwEach("cube", true) + throwEach("spheres", true) > 50);
}

TEST_CASE("a face that throws asks no splits: bumpPair's gentle face the same wherever its sharp face's meshing "
  "threw") {
  const cadgeom::Model m = load("bumpPairSharpFirst");
  // (The splits the sharp face asks: rounds run with nothing thrown.)
  CHECK(run(m, -1, 0, 0).rounds > 1);
  CHECK(throwEach("bumpPairSharpFirst", false) > 10);
}

TEST_CASE("a face whose cap memoryBudget lowered keeps it said when its meshing throws: its cap, and the cap before") {
  const cadgeom::Model m = load("cube");
  CHECK(m.ok());
  PartOptions o = throwOptions();
  o.verdictBudget = size_t{1} << 20;
  o.memoryBudget = static_cast<double>(o.verdictBudget) + 320 * 1000.0;
  // (At its first meshing's last allocation, its cap made: counted with nothing thrown first.)
  target = 0, throwAt = -1, counted = 0, kind = 0, past = false, current = -1;
  { PartMesher count(m, o); }
  CHECK(counted > 10);
  throwAt = counted, counted = 0, past = false, current = -1;
  {
    PartMesher pm(m, o);
    const FaceMesh& F = pm.face(0);
    CHECK(F.status == cadgeom::Status::noConvergence);
    CHECK(F.cause.rfind("out of memory meshing it (", 0) == 0);
    CHECK_EQ(F.cap, 1000.0);
    CHECK(F.capBeforeMemory > F.cap);
  }
  target = -1;
}

TEST_CASE("tc_tessellate: the part's meshing throwing past its faces' catch (its output's buffers) fails the part, "
  "-1 and the cause; the next call meshes it as before") {
  const tessfixtures::Model* t = tessfixtures::model("cube");
  const fixtures::Model* fx = t ? nullptr : fixtures::model("cube");
  const uint8_t* data = t ? t->data : fx->data;
  const int size = static_cast<int>(t ? t->size : fx->size);
  CHECK_EQ(tc_tessellate(data, size, 0.05, 0.2, 0, 0, 0, 0), 0);
  const int vertices = tc_num_vertices(), indices = tc_num_indices();
  CHECK(vertices > 0 && indices > 0);
  // (The positions' buffer, reserved at once, 3 floats a vertex: of the allocations of its size, the one before the
  // last, the normals' buffer; others of that size inside the faces' meshing, which their own catch takes.)
  sizeWatched = 12 * static_cast<std::size_t>(vertices), sizeCount = 0, throwNth = 0;
  CHECK_EQ(tc_tessellate(data, size, 0.05, 0.2, 0, 0, 0, 0), 0);
  CHECK(sizeCount >= 2);
  throwNth = sizeCount - 1, sizeCount = 0;
  CHECK_EQ(tc_tessellate(data, size, 0.05, 0.2, 0, 0, 0, 0), -1);
  sizeWatched = 0, throwNth = 0;
  // (In WebAssembly with the memory in use: "out of memory meshing the part (... GiB of WebAssembly's 4 in use)".)
  const std::string diag = tc_diag();
  CHECK(diag.rfind("{\"error\":\"out of memory meshing the part", 0) == 0);
  CHECK(diag.find("mesh it at a lower stretch cap, or defeature it\"}") != std::string::npos);
  CHECK_EQ(tc_num_vertices(), 0);
  CHECK_EQ(tc_tessellate(data, size, 0.05, 0.2, 0, 0, 0, 0), 0);
  CHECK_EQ(tc_num_vertices(), vertices);
  CHECK_EQ(tc_num_indices(), indices);
}

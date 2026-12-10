// =====================================================
// Course browsing — which teachers feed the course tab
// =====================================================
// The course tab browses the platform, not the teacher switch that lives on
// the teacher tab. A student who never flipped that switch still gets every
// published course, which is what the tab promises. The platform flag still
// decides whether other teachers are visible at all: the API only fills
// `allTeachers` when it is on, so an empty list falls back to the teachers
// the student is linked to.

export function courseBrowsingTeachers<T>(allTeachers: T[], linkedTeachers: T[]): T[] {
  return allTeachers.length > 0 ? allTeachers : linkedTeachers;
}

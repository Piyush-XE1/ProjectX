// AKGEC campus layout for the 3D simulation.
// Sources: AKGEC official site (block names, visual tour photos) and the AKGEC
// information booklet (block descriptions and rough arrangement). Positions are
// an approximate arrangement built from those descriptions, NOT a surveyed map.
// Units are metres. Edit entries to correct names, positions or heights.
//
// The campus is a grid of "cells" between roads. Each cell is centred at
// (cx, cz) and is about 60 x 50 m. Keep footprints within a cell (w <= 44, d <= 34).

export const LANES_X = [-150, -90, -30, 30, 90, 150];
export const LANES_Z = [-125, -75, -25, 25, 75, 125];

// kind: building | arc (curved lecture theatre) | amphi (amphitheatre) |
//       field | parking | plaza | lawn | court | gate
export const BUILDINGS = [
  // North row (near main gate: Administrative block is the first block inside the gate)
  { id: 'admin', photo: 'admin', name: 'Administrative Block (AKGEC)', kind: 'building', type: 'Administration', cx: -120, cz: -100, w: 40, d: 30, floors: 5, shape: 'U' },
  { id: 'me', name: 'Mechanical Block (AKGEC)', kind: 'building', type: 'Academic', cx: -60, cz: -100, w: 40, d: 30, floors: 4, shape: 'L' },
  { id: 'parking-n', name: 'Professor Parking', kind: 'parking', type: 'Parking', cx: 0, cz: -100, w: 44, d: 34 },
  { id: 'amphi', name: 'Amphitheatre (500+ seats)', kind: 'amphi', type: 'Event', cx: 60, cz: -100, w: 36, d: 30 },
  { id: 'cricket', name: 'AKGEC Cricket Ground', kind: 'field', type: 'Sports', cx: 120, cz: -100, w: 44, d: 32 },

  // Second row. BB block sits behind Admin, linked by a gallery.
  { id: 'bb', name: 'Back Block (AKGEC)', kind: 'building', type: 'Academic', cx: -120, cz: -50, w: 40, d: 30, floors: 4 },
  { id: 'canteen', name: 'Mechanical Canteen', kind: 'building', type: 'Food', cx: -60, cz: -50, w: 30, d: 20, floors: 1 },
  { id: 'lt', photo: 'lt', name: 'Lecture Complex (AKGEC)', kind: 'arc', type: 'Academic', cx: 0, cz: -50, w: 36, d: 28, floors: 2 },
  { id: 'seminar', name: 'Seminar Halls (AKGEC)', kind: 'building', type: 'Academic', cx: 60, cz: -50, w: 40, d: 30, floors: 3 },
  { id: 'girls-hostel', photo: 'hostel', name: 'Girls Hostel (AKGEC)', kind: 'building', type: 'Hostel', cx: 120, cz: -50, w: 36, d: 32, floors: 6, shape: 'L' },

  // Centre row. CS/IT block is the tallest (7 storeys), behind the lecture theatres.
  { id: 'boys-senior', name: 'Senior Boys Hostel', kind: 'building', type: 'Hostel', cx: -120, cz: 0, w: 40, d: 32, floors: 6, shape: 'U' },
  { id: 'computer', name: 'Computer Centre (AKGEC)', kind: 'building', type: 'Academic', cx: -60, cz: 0, w: 40, d: 30, floors: 3 },
  { id: 'cs', photo: 'cs', facade: 'concrete', name: 'CS-IT Block', kind: 'building', type: 'Academic', cx: 0, cz: 0, w: 36, d: 28, floors: 7, color: '#e4e0d6' },
  { id: 'plaza', name: 'Central Plaza', kind: 'plaza', type: 'Plaza', cx: 60, cz: 0, w: 44, d: 40 },
  { id: 'sdc', facade: 'concrete', name: 'Software Incubator (SDC-SI)', kind: 'building', type: 'Facility', cx: 120, cz: 0, w: 40, d: 30, floors: 3, color: '#cfcac0' },

  // Fourth row
  { id: 'boys-junior', name: 'Boys Hostel 3', kind: 'building', type: 'Hostel', cx: -120, cz: 50, w: 40, d: 30, floors: 5 },
  { id: 'lawn', name: 'Civil Lawn', kind: 'lawn', type: 'Green space', cx: -60, cz: 50, w: 44, d: 40 },
  { id: 'open-lawn', name: 'Open Lawn (AKGEC)', kind: 'lawn', type: 'Green space', cx: 0, cz: 50, w: 44, d: 40 },
  { id: 'kho-kho', name: 'Kho Kho Ground', kind: 'field', type: 'Sports', cx: 60, cz: 50, w: 44, d: 32 },
  { id: 'parking-s', name: 'Visitor Parking (AKGEC)', kind: 'parking', type: 'Parking', cx: 120, cz: 50, w: 44, d: 34 },

  // South row
  { id: 'staff', name: 'Faculty Residence (AKGEC)', kind: 'building', type: 'Staff', cx: -120, cz: 100, w: 40, d: 30, floors: 4 },
  { id: 'basketball', name: 'Basketball & Badminton Courts (AKGEC)', kind: 'court', type: 'Sports', cx: -60, cz: 100, w: 40, d: 30 },
  { id: 'gym', facade: 'concrete', name: 'Sports Centre and Gymnasium', kind: 'building', type: 'Facility', cx: 0, cz: 100, w: 36, d: 28, floors: 2, color: '#cfcac0' },
  { id: 'faculty', name: 'Faculty Residence Block (AKGEC)', kind: 'building', type: 'Staff', cx: 60, cz: 100, w: 36, d: 28, floors: 4 },
  { id: 'football', name: 'AKGEC Football Ground', kind: 'field', type: 'Sports', cx: 120, cz: 100, w: 44, d: 32 },

  // Main gate, at the end of the entrance road
  { id: 'gate', name: 'Main Gate', kind: 'gate', type: 'Entrance', cx: -150, cz: -165, w: 30, d: 8, h: 8 },
];

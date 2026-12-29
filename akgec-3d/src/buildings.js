// Campus layout for the AKGEC 3D simulation.
// Units are metres (approximate). This is a STYLISED layout: edit the entries
// below to match the real campus (names, positions, sizes, floors).
//
// The campus is a grid of "cells" between roads. Each cell is centred at
// (cx, cz) and is about 60 x 50 m. Keep footprints inside their cell
// (w <= 44, d <= 34) so roads stay clear.

export const LANES_X = [-150, -90, -30, 30, 90, 150];
export const LANES_Z = [-125, -75, -25, 25, 75, 125];

// kind: 'building' | 'field' | 'parking' | 'plaza' | 'lawn' | 'court' | 'gate'
export const BUILDINGS = [
  // Row 1 (north)
  { id: 'parking-n', name: 'Parking', kind: 'parking', type: 'Parking', cx: -120, cz: -100, w: 44, d: 34 },
  { id: 'library', name: 'Central Library', kind: 'building', type: 'Academic', cx: -60, cz: -100, w: 40, d: 30, floors: 4 },
  { id: 'admin', name: 'Administrative Block', kind: 'building', type: 'Administration', cx: 0, cz: -100, w: 40, d: 30, floors: 5 },
  { id: 'auditorium', name: 'Auditorium', kind: 'building', type: 'Event', cx: 60, cz: -100, w: 36, d: 30, h: 12 },
  { id: 'cricket', name: 'Cricket Ground', kind: 'field', type: 'Sports', cx: 120, cz: -100, w: 44, d: 32 },

  // Row 2
  { id: 'hostel-a', name: "Boys' Hostel A", kind: 'building', type: 'Hostel', cx: -120, cz: -50, w: 40, d: 30, floors: 6 },
  { id: 'canteen', name: 'Canteen', kind: 'building', type: 'Food', cx: -60, cz: -50, w: 30, d: 20, floors: 1 },
  { id: 'mech', name: 'Mechanical Engg.', kind: 'building', type: 'Academic', cx: 0, cz: -50, w: 44, d: 30, floors: 5 },
  { id: 'civil', name: 'Civil Engg.', kind: 'building', type: 'Academic', cx: 60, cz: -50, w: 40, d: 30, floors: 4 },
  { id: 'girls-hostel', name: "Girls' Hostel", kind: 'building', type: 'Hostel', cx: 120, cz: -50, w: 36, d: 32, floors: 6 },

  // Row 3 (centre)
  { id: 'hostel-b', name: "Boys' Hostel B", kind: 'building', type: 'Hostel', cx: -120, cz: 0, w: 40, d: 32, floors: 6 },
  { id: 'cse', name: 'Computer Science & IT', kind: 'building', type: 'Academic', cx: -60, cz: 0, w: 40, d: 30, floors: 5 },
  { id: 'plaza', name: 'Central Plaza', kind: 'plaza', type: 'Plaza', cx: 0, cz: 0, w: 44, d: 40 },
  { id: 'ece', name: 'Electronics & Communication', kind: 'building', type: 'Academic', cx: 60, cz: 0, w: 40, d: 30, floors: 5 },
  { id: 'eee', name: 'Electrical Engg.', kind: 'building', type: 'Academic', cx: 120, cz: 0, w: 40, d: 30, floors: 4 },

  // Row 4
  { id: 'workshop', name: 'Workshop', kind: 'building', type: 'Facility', cx: -120, cz: 50, w: 40, d: 30, floors: 1, h: 8 },
  { id: 'science', name: 'Applied Sciences', kind: 'building', type: 'Academic', cx: -60, cz: 50, w: 40, d: 30, floors: 3 },
  { id: 'lawn', name: 'Open Lawn', kind: 'lawn', type: 'Green space', cx: 0, cz: 50, w: 44, d: 40 },
  { id: 'placement', name: 'Training & Placement Cell', kind: 'building', type: 'Administration', cx: 60, cz: 50, w: 36, d: 28, floors: 3 },
  { id: 'parking-s', name: 'Visitor Parking', kind: 'parking', type: 'Parking', cx: 120, cz: 50, w: 44, d: 34 },

  // Row 5 (south)
  { id: 'staff', name: 'Staff Quarters', kind: 'building', type: 'Staff', cx: -120, cz: 100, w: 40, d: 30, floors: 4 },
  { id: 'hostel-c', name: "Boys' Hostel C", kind: 'building', type: 'Hostel', cx: -60, cz: 100, w: 40, d: 32, floors: 6 },
  { id: 'basketball', name: 'Basketball Court', kind: 'court', type: 'Sports', cx: 0, cz: 100, w: 40, d: 30 },
  { id: 'gym', name: 'Gym & Sports Complex', kind: 'building', type: 'Facility', cx: 60, cz: 100, w: 36, d: 28, floors: 2 },
  { id: 'hockey', name: 'Football Ground', kind: 'field', type: 'Sports', cx: 120, cz: 100, w: 44, d: 32 },

  // Main gate, at the end of the entrance road
  { id: 'gate', name: 'Main Gate', kind: 'gate', type: 'Entrance', cx: -150, cz: -165, w: 30, d: 8, h: 8 },
];

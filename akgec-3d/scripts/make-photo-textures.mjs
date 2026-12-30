// Crops real campus photos into textures for the 3D model.
// Source photos live in ../image-search (not committed). Output goes to public/photos
// (not committed). If the sources are missing, this does nothing and the model falls
// back to its procedural textures.
import sharp from 'sharp';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(import.meta.dirname, '..', '..', 'image-search');
const OUT = join(import.meta.dirname, '..', 'public', 'photos');

// [output name, source file, left, top, width, height] as fractions of the source image
const CROPS = [
  ['admin', 'akgec-ghaziabad-campus-aerial-view-1.jpg', 0.54, 0.30, 0.30, 0.38],
  // ground-level photos from the college's visual tour (the official CS/IT, Mechanical and Lecture Complex images)
  ['cs', 'akgec-ac-in-wp-content-uploads-2019-05-c-3.jpg', 0.0, 0.0, 1.0, 1.0],
  ['mech', 'akgec-ac-in-wp-content-uploads-2019-05-m-2.jpg', 0.0, 0.0, 1.0, 1.0],
  ['lt', 'akgec-ac-in-wp-content-uploads-2019-05-l-1.jpg', 0.0, 0.0, 1.0, 1.0],
  ['hostel', 'akgec-ghaziabad-campus-aerial-view-2.jpg', 0.0, 0.1, 0.5, 0.5],
  ['path', 'akgec-ghaziabad-campus-aerial-view-2.jpg', 0.6, 0.45, 0.14, 0.5],
  ['lawn', 'akgec-ghaziabad-campus-aerial-view-3.jpg', 0.36, 0.8, 0.14, 0.18],
];

if (!existsSync(SRC)) {
  console.log('photos: ../image-search not found, skipping (procedural textures will be used)');
  process.exit(0);
}
mkdirSync(OUT, { recursive: true });
for (const [name, file, l, t, w, h] of CROPS) {
  const src = join(SRC, file);
  if (!existsSync(src)) { console.log(`photos: missing ${file}, skipping ${name}`); continue; }
  const meta = await sharp(src).metadata();
  const box = {
    left: Math.round(l * meta.width), top: Math.round(t * meta.height),
    width: Math.round(w * meta.width), height: Math.round(h * meta.height),
  };
  await sharp(src).extract(box).resize(1024, 1024, { fit: 'fill' }).jpeg({ quality: 88 }).toFile(join(OUT, `${name}.jpg`));
  console.log(`photos: ${name}.jpg`);
}

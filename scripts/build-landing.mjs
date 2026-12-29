import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('landing-dist', { recursive: true });
cpSync('landing', 'landing-dist', { recursive: true });
console.log('Built landing page in landing-dist/');

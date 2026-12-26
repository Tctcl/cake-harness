import { createFromSource } from 'fumadocs-core/search/server';
import { docs } from '@/lib/source.ts';

export const revalidate = false;

export const { staticGET: GET } = createFromSource(docs.en, { language: 'english' });

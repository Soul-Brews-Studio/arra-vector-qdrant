/** Tests that need an arra checkout (ARRA_SRC=/path/to/arra-oracle-v3, `just prove`) import it from here; without it they skip. */
import { join } from 'node:path';

export const ARRA_SRC = process.env.ARRA_SRC || '';
export const arra = <T = any>(path: string): Promise<T> => import(join(ARRA_SRC, 'src', path));
export const arraFile = (path: string) => join(ARRA_SRC, 'src', path);

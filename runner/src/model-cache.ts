import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

/** Share downloaded model artifacts only; auth and task state stay in the temporary home. */
export async function modelCache(root: string, setting = process.env.PI_MODEL_CACHE_DIR) {
  if (setting === 'off') return null;
  const directory = resolve(root, setting || 'artifacts/cache/huggingface');
  await mkdir(join(directory, 'hub'), { recursive: true, mode: 0o700 });
  await mkdir(join(directory, 'xet'), { recursive: true, mode: 0o700 });
  return {
    directory,
    args: ['--volume', `${directory}:/model-cache`,
      '--env', 'HF_HUB_CACHE=/model-cache/hub',
      '--env', 'HUGGINGFACE_HUB_CACHE=/model-cache/hub',
      '--env', 'TRANSFORMERS_CACHE=/model-cache/hub',
      '--env', 'HF_XET_CACHE=/model-cache/xet'],
  };
}

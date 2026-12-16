import { beforeEach } from 'vitest';
import { installChrome } from './chrome-mock';

beforeEach(() => {
  installChrome();
});

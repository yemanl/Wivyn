import { ask, implement } from '@wivyn/accord';
import { transcript } from '../state';

/** Answers to Wivyn's questions go into the preview transcript. */
export default implement(ask, transcript.ask);

import { loadImageBedConfig } from './image-bed';

const key = 'nolora.image-bed.confirm';

/** Whether a pasted or dropped image asks before going to the image bed. On unless turned off. */
export const confirmsUpload = () => localStorage.getItem(key) !== 'off';
export const setConfirmsUpload = (on: boolean) => localStorage.setItem(key, on ? 'on' : 'off');

/** Read for each upload, so a change in Settings applies to the next image. */
export function uploadConfirmation() {
  const remote = loadImageBedConfig().provider !== 'local';
  return { remote, confirm: remote && confirmsUpload() };
}

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}
export function requireRecord(value, name = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError(name + ' must be an object.');
  return value;
}
export function requireArray(value, name, max = 2048) {
  if (!Array.isArray(value) || value.length > max) throw new InputError(name + ' must be an array within its size limit.');
  return value;
}
export function requireText(value, name, max = 1_048_576) {
  if (typeof value !== 'string' || value.length > max) throw new InputError(name + ' must be text within its size limit.');
  return value;
}
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
}

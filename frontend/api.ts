export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function api<T>(path: string, input?: Record<string, FormDataEntryValue | boolean>): Promise<T> {
  const response = await fetch('/api/' + path, input && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.message);
  return result;
}

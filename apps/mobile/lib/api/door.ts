import { apiJson, apiResult } from '../http/api-client';
import { ENDPOINTS, endpointPath } from './endpoints';
import { ApiError } from '../http/api-error';

export const doorQueryKey = (gymId: string) => ['door', gymId] as const;

export function getMyDoor(signal?: AbortSignal) {
  return apiJson<{ visible: boolean }>(endpointPath(ENDPOINTS.getMyDoor), {
    method: ENDPOINTS.getMyDoor.method,
    signal,
  });
}

export async function openMyDoor(location: {
  latitude: number;
  longitude: number;
  accuracy: number;
}) {
  // Preserve the body cooldown field, which the generic error envelope omits.
  const result = await apiResult<
    { opened: true; checkInId: string },
    { code: string; retryAfterSeconds?: number }
  >(endpointPath(ENDPOINTS.openMyDoor), {
    method: ENDPOINTS.openMyDoor.method,
    json: location,
    acceptStatuses: [400, 403, 409, 422, 429, 500, 502, 503, 504],
  });
  if (!result.ok) {
    throw new ApiError({
      status: result.status,
      code: result.data?.code,
      retryAfterSec: result.data?.retryAfterSeconds,
    });
  }
  if (
    result.data?.opened !== true ||
    typeof result.data.checkInId !== 'string' ||
    !result.data.checkInId
  ) {
    throw new ApiError({ status: 0, code: 'MALFORMED_RESPONSE' });
  }
  return result.data;
}

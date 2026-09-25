/** Allowlisted diagnostics derived from Pi errors; never return provider response text. */
export function describeProviderError(value: unknown) {
  const text = typeof value === 'string' ? value : '';
  const match = /^(?:Error:\s*)?(?:HTTP\s+)?([45]\d{2})(?:\s|:|$)/i.exec(text);
  const httpStatus = match ? Number(match[1]) : null;
  const categories: Record<number, [string, string]> = {
    400: ['invalid_request', 'Provider rejected the request.'],
    401: ['authentication', 'Provider authentication failed.'],
    402: ['payment_required', 'Provider requires credits or payment.'],
    403: ['permission_denied', 'Provider denied access.'],
    404: ['not_found', 'Provider endpoint or model was not found.'],
    408: ['timeout', 'Provider request timed out.'],
    429: ['rate_limit', 'Provider rate limit exceeded.'],
  };
  const [category, summary] = (httpStatus === null ? undefined : categories[httpStatus])
    ?? (httpStatus !== null && httpStatus >= 500 ? ['provider_unavailable', 'Provider service failed.'] : ['unknown', 'Provider request failed; raw details redacted.']);
  return { http_status: httpStatus, category, summary, source: 'pi_error_message', raw_message_redacted: true };
}

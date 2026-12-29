import type { AuthError } from '@supabase/supabase-js';

/** Turn a Supabase auth error into something the user can act on. */
export function authErrorMessage(error: AuthError): string {
  switch (error.code) {
    case 'invalid_credentials':
      return 'Wrong email or password.';
    case 'email_not_confirmed':
      return 'Confirm your email first: open the link we sent you, then sign in. To get a new link, sign up again with the same email.';
    case 'user_already_exists':
    case 'email_exists':
      return 'An account with this email already exists. Sign in or reset your password.';
    case 'same_password':
      return 'The new password must be different from your current one.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many attempts. Wait a few minutes and try again.';
  }
  if (error.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
  if (error.name === 'AuthRetryableFetchError') {
    return 'Could not reach the server. Check your connection and try again.';
  }
  return error.message;
}

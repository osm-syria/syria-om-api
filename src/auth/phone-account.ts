import {HttpErrors} from '@loopback/rest';
import {securityId, UserProfile} from '@loopback/security';
import {UserService} from '../services/user.service';

/**
 * The signed-in user, when the account has a phone number (phone and PIN, an SMS code or Telegram). Anonymous
 * accounts get 403 with the code phone_account_required, and the app asks them to sign in with their number.
 */
export async function requirePhoneUser(users: UserService, profile: UserProfile, why: string): Promise<string> {
  const user = await users.findById(profile[securityId]);
  if (!user) throw new HttpErrors.Unauthorized('User no longer exists');
  if (user.anonymous || !user.phone_e164) {
    const err = new HttpErrors.Forbidden(why);
    Object.assign(err, {code: 'phone_account_required'});
    throw err;
  }
  return user.id;
}

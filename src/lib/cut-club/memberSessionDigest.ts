import {createHash} from 'node:crypto';
/** Existing CUT CLUB member-session digest domain; changing this would revoke existing sessions. */
export function digestMemberSessionToken(token:string):string{
 return createHash('sha256').update('cutclub-member-session-v1:').update(token).digest('hex');
}

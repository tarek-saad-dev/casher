/** Switch for CUT CLUB schools and universities (migration 058). Off unless exactly "true". */
export const schoolsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.CUT_CLUB_SCHOOLS_ENABLED === 'true';

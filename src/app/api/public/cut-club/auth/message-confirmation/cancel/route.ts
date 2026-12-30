import type {NextRequest} from 'next/server';
import {canonicalMessageRoute} from '@/lib/cut-club/messageConfirmationRuntimeRoute';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function POST(req:NextRequest){return canonicalMessageRoute(req,'cancel');}

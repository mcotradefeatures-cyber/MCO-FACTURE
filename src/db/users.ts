import {
  ensureSchemaReady,
  resolveSupabaseBackend,
  rethrowSupabaseError,
} from './index.ts';
import { users } from './schema.ts';

const SHARED_WORKSPACE_UID = 'shared-workspace';

export interface DbUserRecord {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName = ''
): Promise<DbUserRecord> {
  try {
    const backend = resolveSupabaseBackend();

    if (backend.kind === 'supabase-rest') {
      try {
        await ensureSchemaReady();
      } catch {
        // Ignore optional SQL URL DDL if only REST API credentials are set
      }

      const { data, error } = await backend.client
        .from('users')
        .upsert(
          {
            uid,
            email,
            display_name: displayName,
          },
          { onConflict: 'uid' }
        )
        .select('id, uid, email, display_name')
        .single();

      if (error || !data) {
        throw error ?? new Error('Upsert user returned no row.');
      }

      return {
        id: Number(data.id),
        uid: String(data.uid),
        email: String(data.email),
        displayName:
          typeof data.display_name === 'string' ? data.display_name : '',
      };
    }

    await ensureSchemaReady();
    const result = await backend.db
      .insert(users)
      .values({
        uid,
        email,
        displayName,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName,
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    rethrowSupabaseError(
      error,
      'getOrCreateUser',
      'Impossible de synchroniser le profil utilisateur sur Supabase.'
    );
  }
}

export async function getSharedWorkspaceUserId(): Promise<number> {
  const user = await getOrCreateUser(
    SHARED_WORKSPACE_UID,
    'workspace@mcogroupe.mg',
    'Espace Partagé'
  );
  return user.id;
}

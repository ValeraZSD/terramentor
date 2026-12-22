import { phoneApp } from '../phoneApp';

/**
 * The PDF another app shared with this one, or null when there is none (always
 * null in a browser). Its address is good for one read, so the file is let go
 * whether or not the read worked: a second try could only be refused.
 */
export async function takeSharedFile(): Promise<File | null> {
    const phone = phoneApp();
    if (!phone) return null;
    const { file } = await phone.shared();
    if (!file) return null;
    try {
        const res = await fetch(file.url);
        if (!res.ok) throw new Error(`Error ${res.status}`);
        return new File([await res.blob()], file.name, { type: 'application/pdf' });
    } finally {
        void phone.sharedDone({ id: file.id }).catch(() => { /* the app drops it by itself later */ });
    }
}

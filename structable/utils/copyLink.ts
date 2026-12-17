import { toast } from 'sonner';
import logger from './logger';

/** Puts a link on the clipboard and says so (or says it could not, with the link to copy by hand). */
export async function copyLink(link: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(link);
    toast.success('Link copied', { id: 'link-copied' });
  } catch (error) {
    logger.warn({ error: String(error) }, 'could not copy the link');
    toast.error(`Could not copy the link; copy it from here: ${link}`, { id: 'link-copied', duration: 15_000 });
  }
}

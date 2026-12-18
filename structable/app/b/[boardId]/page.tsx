import ClientBoardPage from '../../../components/ClientBoardPage';

/** A whiteboard (a Board node): /b/<board>. The same board opens as a table at /t/board/<board>. */
export default async function Page({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  return <ClientBoardPage boardId={decodeURIComponent(boardId)} />;
}

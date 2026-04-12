/**
 * Layout for public-facing pages (login, handle pages, etc.).
 * Note: The actual shell structure (Header/Footer) is provided by the parent AppLayout.
 */
export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {children}
    </>
  );
}

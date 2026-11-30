import { ApplicationLayout } from '../application-layout'

// Title and description come from the page's `generateMetadata`, in the reader's language.
export default function Layout({ children }: { children: React.ReactNode }) {
  return <ApplicationLayout showMobileSearchForm={true}>{children}</ApplicationLayout>
}

import { FormSkeleton, PageHeaderSkeleton, SiteHeaderSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen">
      <SiteHeaderSkeleton />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <PageHeaderSkeleton titleWidth="w-48" />
        <FormSkeleton fields={5} />
      </main>
    </div>
  );
}

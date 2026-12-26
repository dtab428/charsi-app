import { FormSkeleton, PageHeaderSkeleton, SiteHeaderSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen">
      <SiteHeaderSkeleton />
      <main className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-4 py-5">
        <PageHeaderSkeleton titleWidth="w-48" />
        <FormSkeleton fields={5} />
      </main>
    </div>
  );
}

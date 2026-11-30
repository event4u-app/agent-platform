/** The other product is installed: the window shows the CLI's refusal instead of the app. */
export function Refused({ message }: { message: string }) {
  return (
    <div role="alert" className="flex h-full items-center justify-center p-8">
      <pre className="max-w-2xl whitespace-pre-wrap text-sm">{message}</pre>
    </div>
  );
}

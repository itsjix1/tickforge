# Runs a program with hard limits for memory and processor time, like a small cloud
# instance: limited.ps1 <megabytes> <processors> <program> [arguments...]
# Writes one line of JSON per second to standard error: working set of all processes,
# highest committed memory, and used processor time.
param([int]$Megabytes, [double]$Processors, [string]$Program,
  [Parameter(ValueFromRemainingArguments)][string[]]$Rest)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Job {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic Basic; public Io Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit,
    PeakProcessMemoryUsed, PeakJobMemoryUsed; }
  [StructLayout(LayoutKind.Sequential)] struct Cpu { public uint Flags, Rate; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long TotalUserTime, TotalKernelTime, C, D; public uint E, F, G, H; }
  [StructLayout(LayoutKind.Sequential)] struct Pids { public uint Assigned, Count;
    [MarshalAs(UnmanagedType.ByValArray, SizeConst = 64)] public UIntPtr[] List; }
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, IntPtr i, uint l);
  [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int c, IntPtr i, uint l, IntPtr r);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  static IntPtr job;
  static void Set<T>(int kind, T value) {
    int size = Marshal.SizeOf(value); IntPtr p = Marshal.AllocHGlobal(size);
    Marshal.StructureToPtr(value, p, false);
    if (!SetInformationJobObject(job, kind, p, (uint)size)) throw new System.ComponentModel.Win32Exception();
    Marshal.FreeHGlobal(p); }
  static T Get<T>(int kind) {
    int size = Marshal.SizeOf(typeof(T)); IntPtr p = Marshal.AllocHGlobal(size);
    if (!QueryInformationJobObject(job, kind, p, (uint)size, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    T v = (T)Marshal.PtrToStructure(p, typeof(T)); Marshal.FreeHGlobal(p); return v; }
  public static void Create(long bytes, double processors) {
    job = CreateJobObject(IntPtr.Zero, null);
    var e = new Extended(); e.Basic.LimitFlags = 0x200 | 0x2000; // job memory, end with this process
    e.JobMemoryLimit = (UIntPtr)(ulong)bytes; Set(9, e);
    if (processors > 0) Set(15, new Cpu { Flags = 1 | 4, // hard cap, in 1/10000 of all processors
      Rate = (uint)Math.Max(1, Math.Round(processors / Environment.ProcessorCount * 10000)) }); }
  public static void Assign(IntPtr process) {
    if (!AssignProcessToJobObject(job, process)) throw new System.ComponentModel.Win32Exception(); }
  public static double CpuSeconds() { var a = Get<Accounting>(1); return (a.TotalUserTime + a.TotalKernelTime) / 1e7; }
  public static long PeakBytes() { return (long)(ulong)Get<Extended>(9).PeakJobMemoryUsed; }
  public static int[] List() { var p = Get<Pids>(3); var r = new int[p.Count];
    for (int i = 0; i < r.Length; i++) r[i] = (int)(ulong)p.List[i]; return r; }
}
'@

[Job]::Create($Megabytes * 1MB, $Processors)
$start = New-Object System.Diagnostics.ProcessStartInfo $Program, (($Rest | ForEach-Object { '"' + $_ + '"' }) -join ' ')
$start.UseShellExecute = $false
$process = [System.Diagnostics.Process]::Start($start)
[Job]::Assign($process.Handle)
while (-not $process.WaitForExit(1000)) {
  $working = [Job]::List() | ForEach-Object { (Get-Process -Id $_ -ErrorAction SilentlyContinue).WorkingSet64 }
  $sizes = ($working | ForEach-Object { [math]::Round($_ / 1MB) }) -join ','
  [Console]::Error.WriteLine(('{{"mb":[{0}],"peakMb":{1},"cpuSeconds":{2}}}' -f $sizes,
    [math]::Round([Job]::PeakBytes() / 1MB), [Job]::CpuSeconds().ToString([cultureinfo]::InvariantCulture)))
}
exit $process.ExitCode

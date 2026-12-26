$ErrorActionPreference='Stop'
$source=Join-Path $env:NOTCH_KVM_NATIVE_DIRECTORY 'kvm-native.cs'
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Web.Extensions -TypeDefinition ([IO.File]::ReadAllText($source))
[NotchKvmNative]::Run()

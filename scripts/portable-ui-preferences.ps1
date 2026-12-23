# Windows PowerShell 5.1. Data-only portable preference migration; never starts the app.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidateSet('Export','Import')][string]$Action,
  [Parameter(Mandatory=$true)][string]$PortableDir,
  [Parameter(Mandatory=$true)][string]$PreferencesFile
)
$ErrorActionPreference='Stop'
$exitCode=1; $image=$null; $inputHandle=$null; $temp=$null; $mutex=$null; $mutexHeld=$false
try {
  function Absolute([string]$value){
    if(-not [IO.Path]::IsPathRooted($value)){throw 'Supply absolute local paths.'}
    $p=[IO.Path]::GetFullPath($value).TrimEnd('\')
    if(-not $p -or $p.StartsWith('\\') -or -not [IO.Path]::GetFileName($p) -or $p.Substring(2).Contains(':')){throw 'Use a local path, not a drive root or stream.'}
    return $p
  }
  function NoLinks([string]$p){
    for($i=$p;$i;){
      if([IO.File]::Exists($i) -or [IO.Directory]::Exists($i)){
        if(([IO.File]::GetAttributes($i) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Linked input or output is not supported.'}
      }
      $parent=[IO.Directory]::GetParent($i);$i=if($parent){$parent.FullName}else{$null}
    }
  }
  function ReadBounded([IO.Stream]$stream,[int]$limit){
    if($stream.Length -lt 2 -or $stream.Length -gt $limit){throw 'Invalid preference file size.'}
    $bytes=[byte[]]::new([int]$stream.Length);$n=0
    while($n -lt $bytes.Length){$r=$stream.Read($bytes,$n,$bytes.Length-$n);if($r -lt 1){throw 'Short read.'};$n+=$r}
    $bom=$bytes.Length -ge 3 -and $bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191
    $off=if($bom){3}else{0}
    $txt=[Text.UTF8Encoding]::new($false,$true).GetString($bytes,$off,$bytes.Length-$off)
    return @{Text=$txt;BOM=$bom}
  }
  function ValidPair($theme,$lang){
    if($theme -isnot [string] -or $theme -cnotin @('light','dark','system')){throw 'Unsupported theme.'}
    if($null -ne $lang -and ($lang -isnot [string] -or $lang -cnotin @('en','es','pt','fr','de','zh','ja','ko','ru','tr','vi'))){throw 'Unsupported language.'}
  }
  function SafeValue($obj,[string]$key,$fallback){
    if($obj.Fields.ContainsKey($key)){return $obj.Value($key)}
    return $fallback
  }
  function WriteNew([string]$path,[byte[]]$bytes,$acl){
    # Apply the original file's DACL atomically AT creation, before writing any private bytes.
    $h=if($null -eq $acl){[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)}else{
      [IO.FileStream]::new($path,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
    }
    $written=$false
    try{$h.Write($bytes,0,$bytes.Length);$h.Flush($true);$written=$true}
    finally{$h.Dispose();if(-not $written){[IO.File]::Delete($path)}}
  }
  Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public sealed class PortableUiJson {
 public readonly Dictionary<string,int[]> Fields=new Dictionary<string,int[]>(StringComparer.Ordinal);
 public readonly int Close; readonly string doc; readonly JavaScriptSerializer json;
 static void Spaces(string s,ref int i){while(i<s.Length&&" \r\n\t".IndexOf(s[i])>=0)i++;}
 static int EndString(string s,int i){if(s[i++]!='"')throw new FormatException();while(i<s.Length){char c=s[i++];if(c=='"')return i;if(c=='\\')i++;}throw new FormatException();}
 static int EndValue(string s,int i){if(s[i]=='"')return EndString(s,i);if(s[i]=='{'||s[i]=='['){int depth=0;while(i<s.Length){char c=s[i];if(c=='"'){i=EndString(s,i);continue;}i++;if(c=='{'||c=='[')depth++;else if(c=='}'||c==']'){if(--depth==0)return i;}}throw new FormatException();}int a=i;while(i<s.Length&&",} \t\r\n".IndexOf(s[i])<0)i++;if(i==a)throw new FormatException();return i;}
 public PortableUiJson(string text){
  doc=text;json=new JavaScriptSerializer(){MaxJsonLength=262144,RecursionLimit=48};
  if(!(json.DeserializeObject(text) is Dictionary<string,object>))throw new FormatException();
  int i=0;Spaces(doc,ref i);if(doc[i++]!='{')throw new FormatException();Spaces(doc,ref i);
  while(doc[i]!='}'){int k=i;i=EndString(doc,i);string key=json.Deserialize<string>(doc.Substring(k,i-k));Spaces(doc,ref i);if(doc[i++]!=':')throw new FormatException();Spaces(doc,ref i);
   int begin=i;i=EndValue(doc,i);Fields.Add(key,new int[]{begin,i});Spaces(doc,ref i);
   if(doc[i]=='}')break;if(doc[i++]!=',')throw new FormatException();Spaces(doc,ref i);if(doc[i]=='}')throw new FormatException();
  }Close=i++;Spaces(doc,ref i);if(i!=doc.Length)throw new FormatException();
 }
 public static void ReplaceNoBackup(string src,string dst){System.IO.File.Replace(src,dst,null);}
 public object Value(string k){int[] x=Fields[k];return json.DeserializeObject(doc.Substring(x[0],x[1]-x[0]));}
 public string Set(string k,string val){
  if(k!="language"&&k!="theme")throw new FormatException();
  string encoded=json.Serialize(val);
  if(!Fields.ContainsKey(k))return doc.Insert(Close,(Fields.Count==0?"":",")+json.Serialize(k)+":"+encoded);
  int[] x=Fields[k];return doc.Substring(0,x[0])+encoded+doc.Substring(x[1]);
 }
}
'@ | Out-Null
  $base=Absolute $PortableDir;$pref=Absolute $PreferencesFile
  if($pref.Equals($base,[StringComparison]::OrdinalIgnoreCase) -or $pref.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep the exported preference file outside the installation.'}
  $setting=Join-Path $base 'data\settings\app_settings.json';$marker=Join-Path $base '.portable';$exe=Join-Path $base 'DonutOS.exe'
  foreach($p in @($pref,$marker,$exe,$setting)){NoLinks $p}
  if(-not [IO.File]::Exists($marker) -or -not [IO.File]::Exists($exe) -or -not [IO.File]::Exists($setting)){throw 'The portable marker, app or existing settings file is missing.'}
  $h=[Security.Cryptography.SHA256]::Create();try{$key=[BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($base.ToUpperInvariant()))).Replace('-','')}finally{$h.Dispose()}
  # Shared with the existing data-only backup controller, so the two cannot write simultaneously.
  $mutex=[Threading.Mutex]::new($false,'Local\DonutOS-snapshot-'+$key.ToLowerInvariant())
  try{$mutexHeld=$mutex.WaitOne(0)}catch [Threading.AbandonedMutexException]{$mutexHeld=$true;throw 'Previous operation was interrupted.'}
  if(-not $mutexHeld){throw 'Another migration is in progress.'}
  $image=[IO.File]::Open($exe,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
  if([IO.Directory]::GetDirectories($base,'.donut-snapshot-*')|Where-Object {[IO.File]::Exists((Join-Path $_ 'restore-in-progress'))}){throw 'An unfinished data restore needs attention first.'}
  $inputHandle=[IO.File]::Open($setting,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $inputData=ReadBounded $inputHandle 262144
  $current=[PortableUiJson]::new($inputData.Text)
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  if($Action -eq 'Export'){
    if([IO.File]::Exists($pref) -or [IO.Directory]::Exists($pref)){throw 'Choose a new preferences file.'}
    $theme=SafeValue $current 'theme' 'system';$lang=SafeValue $current 'language' $null;ValidPair $theme $lang
    $json=ConvertTo-Json -Compress -InputObject ([ordered]@{format='DonutOS-ui-preferences-v1';theme=$theme;language=$lang})
    $dir=[IO.Path]::GetDirectoryName($pref);if(-not [IO.Directory]::Exists($dir)){throw 'Destination directory does not exist.'}
    $candidate=Join-Path $dir ('.donut-ui-'+[Guid]::NewGuid().ToString('N')+'.tmp')
    WriteNew $candidate ($utf8.GetBytes($json)) $null;$temp=$candidate
    [IO.File]::Move($temp,$pref);$temp=$null
    Write-Output 'PREFERENCES_EXPORTED'
  }else{
    $h=[IO.File]::Open($pref,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try{$payload=ReadBounded $h 1024}finally{$h.Dispose()}
    $snap=[PortableUiJson]::new($payload.Text)
    if($snap.Fields.Count -ne 3 -or -not $snap.Fields.ContainsKey('format') -or -not $snap.Fields.ContainsKey('theme') -or -not $snap.Fields.ContainsKey('language') -or $snap.Value('format') -cne 'DonutOS-ui-preferences-v1'){throw 'Not a two-field preference snapshot.'}
    $t=$snap.Value('theme');$l=$snap.Value('language');ValidPair $t $l
    $oldT=SafeValue $current 'theme' 'system';$oldL=SafeValue $current 'language' $null
    ValidPair $oldT $oldL
    if(($null -eq $oldL -and $null -eq $l -or $oldL -ceq $l) -and $oldT -ceq $t){Write-Output 'PREFERENCES_UNCHANGED'}
    else{
      $changed=$current.Set('theme',$t);$updated=[PortableUiJson]::new($changed)
      # PowerShell coerces null into an empty C# string, so insert JSON null explicitly.
      if($null -eq $l){
        $changed=$updated.Set('language','x');$tmpObj=[PortableUiJson]::new($changed);$span=$tmpObj.Fields['language']
        $changed=$changed.Substring(0,$span[0])+'null'+$changed.Substring($span[1])
      }else{$changed=$updated.Set('language',$l)}
      $validate=[PortableUiJson]::new($changed);ValidPair ($validate.Value('theme')) ($validate.Value('language'))
      $bytes=$utf8.GetBytes($changed);if($inputData.BOM){$bytes=[byte[]](@(239,187,191)+$bytes)}
      $candidate=Join-Path ([IO.Path]::GetDirectoryName($setting)) ('.donut-ui-'+[Guid]::NewGuid().ToString('N')+'.tmp')
      WriteNew $candidate $bytes ([IO.File]::GetAccessControl($setting,[Security.AccessControl.AccessControlSections]::Access));$temp=$candidate
      $inputHandle.Dispose();$inputHandle=$null
      # In-place volume replacement, without copying private settings into a recovery/export file.
      [PortableUiJson]::ReplaceNoBackup($temp,$setting);$temp=$null
      $r=[IO.File]::OpenRead($setting);try{$back=ReadBounded $r 262144}finally{$r.Dispose()}
      if($back.Text -cne $changed -or $back.BOM -ne $inputData.BOM){throw 'Preference readback failed.'}
      Write-Output 'PREFERENCES_IMPORTED'
    }
  }
  $exitCode=0
}catch{
  # Parsing and I/O exceptions can contain fragments of an existing document: never print these.
  [Console]::Error.WriteLine('PREFERENCES_ERROR: no result confirmed. Check paths, supported values, file integrity, and that this portable is closed.')
}finally{
  if($inputHandle){$inputHandle.Dispose()};if($image){$image.Dispose()}
  if($temp -and [IO.File]::Exists($temp)){try{[IO.File]::Delete($temp)}catch{}}
  if($mutexHeld){$mutex.ReleaseMutex()};if($mutex){$mutex.Dispose()}
}
exit $exitCode

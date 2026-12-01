// Copyright © 2026 Vant <sl_kevln@163.com>
import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';

const privateRanges = new BlockList();
for (const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]])
  privateRanges.addSubnet(ip,bits,'ipv4');

export async function fetchVideoResult(location,fetcher,signal) {
  const timeout = AbortSignal.any([signal,AbortSignal.timeout(120000)]);
  for (let redirects=0; redirects<=5; redirects++) {
    const url = new URL(location);
    if (url.protocol!=='https:' || url.username || url.password || url.port || !url.hostname.includes('.') || isIP(url.hostname))
      throw new Error('远程视频下载地址无效');
    const addresses = await lookup(url.hostname,{all:true});
    if (!addresses.length || addresses.some(({address,family}) => family===4 ? privateRanges.check(address,'ipv4') : !/^[23]/i.test(address)))
      throw new Error('远程视频下载地址不可用');
    const response = await fetcher(url,{redirect:'manual',signal:timeout,credentials:'omit'});
    if (![301,302,303,307,308].includes(response.status)) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next) throw new Error('远程视频下载重定向无效');
    location = new URL(next,url);
  }
  throw new Error('远程视频下载重定向次数超限');
}

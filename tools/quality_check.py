#!/usr/bin/env python3
"""Zero-dependency checks for our static SWAYMARK website. Run from repo root."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
import json
import re
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parent.parent
BASELINE_PAGES=['index.html','services.html','work.html','about.html','contact.html','privacy.html','terms.html']
SERVICE_PAGES=['services/web-design.html','services/seo.html']
PAGES=BASELINE_PAGES+SERVICE_PAGES

def page_route(path):
 return '/' if path=='index.html' else '/'+path.removesuffix('.html')

def resolve_file(path, target):
 route=unquote(urlsplit(urljoin(page_route(path),target)).path).lstrip('/')
 if not route or route.endswith('/'):return route+'index.html'
 if (ROOT/route).is_file():return route
 return route+'.html'

class Page(HTMLParser):
 def __init__(self):
  super().__init__(convert_charrefs=True)
  self.tags=[]
  self.links=[]
  self.images=[]
  self.ids=set()
  self.heading=0
  self.scripts=[]
  self._in_ld=False
 def handle_starttag(self,tag,attrs):
  a=dict(attrs)
  self.tags.append((tag,a))
  if 'id' in a:self.ids.add(a['id'])
  if tag=='h1':self.heading+=1
  if tag=='a' and 'href' in a:self.links.append(a['href'])
  if tag=='img':self.images.append(a)
  if tag=='script' and a.get('type')=='application/ld+json': self._in_ld=True
 def handle_data(self,data):
  if self._in_ld:self.scripts.append(data)
 def handle_endtag(self,tag):
  if tag=='script':self._in_ld=False

def tags(page,name,value):
 return [a for t,a in page.tags if t==name and (value is None or all(a.get(k)==v for k,v in value.items()))]

def main():
 errors=[]
 def req(condition,message):
  if not condition:errors.append(message)
 pages={}
 titles=set()
 descriptions=set()
 service_images=set()
 for path in PAGES:
  s=(ROOT/path).read_text(encoding='utf-8')
  parser=Page();parser.feed(s);pages[path]=parser
  req(parser.heading==1,path+': needs exactly 1 H1')
  req(len(tags(parser,'main',None))==1,path+': main landmark')
  req(len(tags(parser,'title',None))==1,path+': title')
  desc_tags=tags(parser,'meta',{'name':'description'})
  req(len(desc_tags)==1,path+': description')
  if desc_tags:
   desc=desc_tags[0].get('content','').strip()
   req(70<=len(desc)<=170,path+': SEO description should be concise (70-170 chars)')
   req(desc not in descriptions,path+': duplicate SEO description')
   descriptions.add(desc)
  title_match=re.search(r'<title>(.*?)</title>',s,re.DOTALL|re.IGNORECASE)
  if title_match:
   title=title_match.group(1).strip()
   req(title not in titles,path+': duplicate SEO title')
   titles.add(title)
  req(len(tags(parser,'meta',{'name':'robots'}))==1,path+': robots')
  req('noindex' not in s.lower(),path+': indexing disabled')
  req('tel:0704347735' in s,path+': public phone link missing')
  req(len(tags(parser,'link',{'rel':'canonical'}))==1,path+': canonical')
  og_images=tags(parser,'meta',{'property':'og:image'})
  req(len(og_images)==1,path+': OG image')
  if path in SERVICE_PAGES and og_images:
   image=og_images[0].get('content','')
   req(image not in service_images and not image.endswith('/assets/og-cover.png'),path+': unique OG image')
   req(bool(image) and (ROOT/resolve_file(path,image)).is_file(),path+': missing OG image')
   service_images.add(image)
  req(len(tags(parser,'meta',{'property':'og:url'}))==1,path+': OG url')
  req(len(parser.scripts)==1,path+': one JSON-LD block')
  try:json.loads(parser.scripts[0])
  except (IndexError,ValueError):errors.append(path+': bad structured data')
  for im in parser.images:
   req(all(k in im for k in ('src','alt','width','height')),path+': image needs alt/dimensions')
   req((ROOT/resolve_file(path,im.get('src',''))).is_file(),path+': missing image '+im.get('src',''))
 not_found=Page();not_found.feed((ROOT/'404.html').read_text(encoding='utf-8'))
 pages['404.html']=not_found
 req(not_found.heading==1,'404.html: needs exactly 1 H1')
 req(any('noindex' in a.get('content','').lower() for a in tags(not_found,'meta',{'name':'robots'})),'404.html: noindex missing')
 req(not tags(not_found,'link',{'rel':'canonical'}),'404.html: should have no canonical')
 req({'/','/services','/contact'}<=set(not_found.links),'404.html: recovery links missing')
 for path,parser in pages.items():
  for link in parser.links:
   if link.startswith(('https://','http://','mailto:','tel:')):continue
   target=resolve_file(path,link)
   fragment=urlsplit(link).fragment
   req((ROOT/target).is_file(),path+': broken link '+link)
   if fragment and target in pages:req(fragment in pages[target].ids,path+': bad anchor '+link)
 base=tags(pages['index.html'],'link',{'rel':'canonical'})[0]['href']
 expected=[base.rstrip('/')+page_route(p) for p in PAGES]
 for path,correct in zip(PAGES,expected):
  req(tags(pages[path],'link',{'rel':'canonical'})[0].get('href')==correct,path+': wrong canonical URL')
 xml=ET.parse(ROOT/'sitemap.xml').getroot()
 locs=[n.text for n in xml.iter() if n.tag.endswith('loc')]
 req(len(locs)==len(expected) and set(locs)==set(expected),'sitemap must list each canonical marketing URL once')
 req((ROOT/'robots.txt').read_text(encoding='utf-8').count('Sitemap: '+base+'sitemap.xml')==1,'robots.txt must advertise primary sitemap')
 req(all('janusoosthuizen2-work.github.io/swaymark-website/' not in (ROOT/p).read_text(encoding='utf-8') for p in PAGES),'old GitHub URL remains in page metadata')
 req('swaymark.studio@gmail.com' in (ROOT/'assets/config.js').read_text(encoding='utf-8'), 'business email missing')
 contact=(ROOT/'contact.html').read_text(encoding='utf-8')
 contact_page=pages['contact.html']
 forms=[a for a in tags(contact_page,'form',None) if 'data-enquiry-form' in a]
 req(len(forms)==1 and 'hidden' in forms[0] and not forms[0].get('action'),'enquiry form must require JavaScript to send to HQ')
 req('formsubmit.co' not in contact.lower() and not tags(contact_page,'input',{'name':'_next'}),'obsolete third-party form handoff remains')
 req(bool(tags(contact_page,'input',{'name':'_honey'})),'form honeypot missing')
 req(any('required' in a for a in tags(contact_page,'input',{'name':'privacy_ack'})),'form privacy acknowledgement missing')
 req('data-enquiry-fallback' in contact and 'mailto:swaymark.studio@gmail.com' in contact,'direct contact fallback missing')
 req('Send enquiry' in contact,'form button copy incorrect')
 req('Prepare my enquiry' not in contact,'old draft form messaging remains')
 req("data-enquiry-form" not in (ROOT/'assets/script.js').read_text(encoding='utf-8'),'outdated JS form interception remains')
 req((ROOT/'thanks.html').is_file(),'thanks page missing')
 if (ROOT/'thanks.html').is_file():
  thanks=(ROOT/'thanks.html').read_text(encoding='utf-8')
  req('<meta name="robots" content="noindex,follow">' in thanks,'thanks page must not be indexed')
  req('data-enquiry-unconfirmed' in thanks and 'data-enquiry-received' in thanks,'thanks page must distinguish direct visits from confirmed enquiries')
 privacy=(ROOT/'privacy.html').read_text(encoding='utf-8')
 req(all(processor in privacy for processor in ('Supabase','Turnstile','Cloudflare Pages')),'privacy notice must describe the HQ form, verification and hosting')
 req('Janus Oosthuizen' in privacy and 'trading name SWAYMARK' in privacy,'privacy notice needs accurate trading identity')
 req('Information Regulator' in privacy and 'POPIA' in privacy,'privacy notice needs personal information rights and regulator route')
 terms=(ROOT/'terms.html').read_text(encoding='utf-8')
 req('Janus Oosthuizen, trading as SWAYMARK' in terms,'terms need correct trading identity')
 req('no online checkout' in terms.lower(),'terms must not imply checkout exists')
 req('separate written agreement' in terms,'terms must distinguish website from service agreements')
 req(contact.find('Before you send:') != -1 and contact.find('Before you send:') < contact.find('>Send enquiry'), 'privacy notice must appear before submit button')
 work=(ROOT/'work.html').read_text(encoding='utf-8')
 req('01 / WEBSITE CASE STUDY' in work and 'id="perth-case"' in work and 'Clean Carpets &amp; Pest Control Perth' in work,'work page must feature the Perth case study')
 req('SWAYMARK, from plan to launch.' not in work,'removed studio project card must not reappear')
 req(all(name in work for name in ('perth-homepage.webp','perth-carpet-cleaning.webp')),'Perth case-study screenshots are missing')
 req('02 / DESIGN CONCEPT' in work and '03 / DESIGN CONCEPT' in work,'work page must label design concepts')
 req('Client work and testimonials will be published only with permission.' in work,'portfolio disclosure missing')
 services=(ROOT/'services.html').read_text(encoding='utf-8')
 req('Website launch' in services and 'SEO &amp; site improvements' in services and 'Ongoing digital support' in services,'clear service examples missing')
 req('No subscription or paid work starts just by sending an enquiry.' in services,'service scope caveat missing')
 req('href="work.html#perth-case"' in services or 'href="/work#perth-case"' in services,'service to Perth case study link missing')
 if errors:
  print('FAIL:')
  for e in errors:print('  -',e)
  raise SystemExit(1)
 print(f'PASS: {len(PAGES)} marketing pages, the 404 page, metadata, JSON-LD, canonicals, sitemap, linked assets, anchors and contact email.')
if __name__=='__main__':main()

// Research-only, standalone bit-exact Gorilla XOR and middle-out-shaped
// 8-segment Gorilla hybrid. No upstream memory-unsafe C++ codec linked here.
// Numeric 64-bit columns only; metadata, null masks and timestamps are outside
// this benchmark. Exact roundtrip is checked by memcmp at every sample length.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
using u64=uint64_t;
struct Writer {
  std::vector<uint8_t> buf;
  uint8_t used=0;
  explicit Writer(size_t reserve){buf.reserve(reserve);}
  void bits(u64 value,unsigned count){
    if(count>64)throw std::runtime_error("Invalid bit count");
    for(unsigned k=count;k>0;--k){
      if(used==0)buf.push_back(0);
      buf.back()|=uint8_t(((value>>(k-1))&1ULL)<<(7-used));
      used=(used+1)%8;
    }
  }
};
struct Reader {
  const std::vector<uint8_t>& buf;
  size_t cursor=0;unsigned used=0;
  u64 bits(unsigned n){
    if(n>64)throw std::runtime_error("Oversized read");
    u64 v=0;
    for(unsigned i=0;i<n;++i){
      if(cursor>=buf.size())throw std::runtime_error("Truncated Gorilla frame");
      v=(v<<1)|((buf[cursor]>>(7-used))&1);
      if(++used==8){used=0;cursor++;}
    }
    return v;
  }
};
static unsigned leading(u64 v){
  if(v==0)return 64;
#if defined(__GNUC__)||defined(__clang__)
  return unsigned(__builtin_clzll(v));
#else
  unsigned x=0;while(!(v&(1ULL<<63))){++x;v<<=1;}return x;
#endif
}
static unsigned trailing(u64 v){
  if(v==0)return 64;
#if defined(__GNUC__)||defined(__clang__)
  return unsigned(__builtin_ctzll(v));
#else
  unsigned x=0;while(!(v&1)){++x;v>>=1;}return x;
#endif
}
static void encodeLane(Writer& w,const u64* data,size_t count){
  if(!count)return;
  w.bits(data[0],64);
  u64 last=data[0];
  int prevLeading=-1,prevTrailing=-1;
  for(size_t i=1;i<count;i++){
    u64 next=data[i],xorBits=next^last;
    if(xorBits==0){w.bits(0,1);last=next;continue;}
    w.bits(1,1);
    const unsigned lo=std::min(31u,leading(xorBits));
    const unsigned tr=trailing(xorBits);
    if(prevLeading>=0&&int(lo)>=prevLeading&&int(tr)>=prevTrailing){
      w.bits(0,1);
      const unsigned width=64u-unsigned(prevLeading)-unsigned(prevTrailing);
      w.bits(xorBits>>unsigned(prevTrailing),width);
    }else{
      w.bits(1,1);
      const unsigned width=64u-lo-tr;
      w.bits(lo,5);
      w.bits(width%64,6);
      w.bits(xorBits>>tr,width);
      prevLeading=int(lo);prevTrailing=int(tr);
    }
    last=next;
  }
}
static void decodeLane(Reader& r,u64* out,size_t count){
  if(!count)return;
  out[0]=r.bits(64);
  u64 last=out[0];
  int prevLeading=-1,prevTrailing=-1;
  for(size_t i=1;i<count;i++){
    if(r.bits(1)==0){out[i]=last;continue;}
    u64 xorBits=0;
    if(r.bits(1)==0){
      if(prevLeading<0)throw std::runtime_error("Missing Gorilla window");
      const unsigned width=64-unsigned(prevLeading)-unsigned(prevTrailing);
      xorBits=r.bits(width)<<unsigned(prevTrailing);
    }else{
      unsigned lo=unsigned(r.bits(5));
      unsigned width=unsigned(r.bits(6));
      if(width==0)width=64;
      if(lo+width>64)throw std::runtime_error("Corrupt Gorilla bit window");
      unsigned tr=64-lo-width;
      xorBits=r.bits(width)<<tr;
      prevLeading=int(lo);prevTrailing=int(tr);
    }
    out[i]=last^xorBits;
    last=out[i];
  }
}
static std::vector<uint8_t> encode(const std::vector<u64>&data,bool eight){
  Writer w(4096+data.size()*8);
  const size_t lanes=eight?8:1;
  const size_t base=data.size()/lanes,extra=data.size()%lanes;
  // Total value count is known by the block index; no duplicate header.
  size_t index=0;
  for(size_t lane=0;lane<lanes;lane++){
    const size_t n=base+(lane<extra?1:0);
    encodeLane(w,data.data()+index,n);
    index+=n;
  }
  return std::move(w.buf);
}
static std::vector<u64> decode(const std::vector<uint8_t>&bits,size_t count,bool eight){
  Reader reader{bits};
  std::vector<u64> output(count);
  const size_t lanes=eight?8:1;
  const size_t base=count/lanes,extra=count%lanes;
  size_t index=0;
  for(size_t lane=0;lane<lanes;lane++){
    const size_t n=base+(lane<extra?1:0);
    decodeLane(reader,output.data()+index,n);
    index+=n;
  }
  return output;
}
template<typename Func>double medianMicros(Func run){
  std::vector<double> times;
  for(int i=0;i<9;i++){
    auto began=std::chrono::steady_clock::now();
    run();
    auto ended=std::chrono::steady_clock::now();
    times.push_back(std::chrono::duration<double,std::micro>(ended-began).count());
  }
  std::sort(times.begin(),times.end());return times[4];
}
int main(int argc,char**argv){
  if(argc!=2){std::cerr<<"usage: gorilla-hybrid <bench-data-dir>\n";return 1;}
  const std::filesystem::path dir=argv[1];
  std::cout<<std::fixed<<std::setprecision(3);
  for(const auto&entry:std::filesystem::directory_iterator(dir)){
    if(entry.path().extension()!=".raw")continue;
    std::ifstream file(entry.path(),std::ios::binary|std::ios::ate);
    const auto byteLength=file.tellg();
    if(byteLength<=0||byteLength%8!=0)throw std::runtime_error("Invalid raw input");
    file.seekg(0);
    std::vector<u64> data(size_t(byteLength)/8);
    file.read(reinterpret_cast<char*>(data.data()),byteLength);
    for(bool eight:{false,true}){
      const auto encoded=encode(data,eight);
      const auto restored=decode(encoded,data.size(),eight);
      if(std::memcmp(data.data(),restored.data(),size_t(byteLength))!=0)
        throw std::runtime_error("Non-lossless Gorilla roundtrip");
      const double encodeUs=medianMicros([&](){
        auto unused=encode(data,eight);if(unused.empty())throw std::runtime_error("empty");});
      const double decodeUs=medianMicros([&](){
        auto unused=decode(encoded,data.size(),eight);
        if(unused.size()!=data.size())throw std::runtime_error("decode mismatch");});
      auto outputPath=entry.path();
      outputPath.replace_extension(eight?".gorilla8":".gorilla");
      std::ofstream out(outputPath,std::ios::binary);
      out.write(reinterpret_cast<const char*>(encoded.data()),
        static_cast<std::streamsize>(encoded.size()));
      std::cout<<"{\"series\":\""<<entry.path().stem().string()<<"\","
        <<"\"codec\":\""<<(eight?"middle-segmented-gorilla8":"gorilla")<<"\","
        <<"\"rawBytes\":"<<byteLength<<",\"compressedBytes\":"<<encoded.size()<<","
        <<"\"ratio\":"<<double(byteLength)/encoded.size()<<","
        <<"\"encodeUsP50\":"<<encodeUs<<",\"decodeUsP50\":"<<decodeUs<<","
        <<"\"roundtrip\":true}\n";
    }
  }
}
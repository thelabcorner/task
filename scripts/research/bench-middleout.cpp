// Reproducible workload benchmark for the unmodified reference Scalar<T>
// codec in schizofreny/middle-out at pinned commit 0bbe73b...  (WTFPL v2).
// Compile from Task root via:
// g++ -O3 -std=c++17 -Wno-strict-aliasing -I scripts/research/middle-out-upstream
// scripts/research/middle-out-upstream/scalar.cpp scripts/research/bench-middleout.cpp
// -o scripts/research/bench-middleout.exe
#include "scalar.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <numeric>
#include <string>
#include <vector>

using Clock=std::chrono::steady_clock;
using Micros=std::chrono::duration<double,std::micro>;
std::string outputDirectory;

uint64_t state=0x13acf3c7deadbeefULL;
uint64_t nextRandom(){
  state^=state>>12;state^=state<<25;state^=state>>27;
  return state*2685821657736338717ULL;
}
double median(std::vector<double> sample){
  std::sort(sample.begin(),sample.end());return sample[sample.size()/2];
}
template<class T>
void bench(const std::string& name,std::vector<T> data){
  // Upstream SIMD-compatible scalar compressor performs read-ahead from
  // the destination and consumes extra tail padding. We allocate headroom.
  size_t capacity=middleout::Scalar<T>::maxCompressedSize(data.size())+128;
  std::vector<char> encoded(capacity,0);
  std::vector<T> restored(data.size());
  size_t written=middleout::Scalar<T>::compress(data,encoded);
  if(written>capacity){
    std::cerr<<"Exceeded codec destination bound\n";std::exit(3);
  }
  middleout::Scalar<T>::decompress(encoded,data.size(),restored);
  if(std::memcmp(data.data(),restored.data(),data.size()*sizeof(T))!=0){
    std::cerr<<"Roundtrip failed: "<<name<<"\n";std::exit(4);
  }
  if(!outputDirectory.empty()&&(data.size()==2400||data.size()==100000)){
    std::filesystem::create_directories(outputDirectory);
    const auto base=outputDirectory+"/"+name+"-"+std::to_string(data.size());
    std::ofstream raw(base+".raw",std::ios::binary);
    raw.write(reinterpret_cast<const char*>(data.data()),static_cast<std::streamsize>(data.size()*sizeof(T)));
    std::ofstream middle(base+".middle",std::ios::binary);
    middle.write(encoded.data(),static_cast<std::streamsize>(written));
  }
  constexpr int repetitions=7;
  std::vector<double> encodeTimes,decodeTimes;
  encodeTimes.reserve(repetitions);decodeTimes.reserve(repetitions);
  volatile size_t antiOptimize=0;
  for(int repeat=0;repeat<repetitions;repeat++){
    auto t0=Clock::now();
    antiOptimize=antiOptimize+middleout::Scalar<T>::compress(data,encoded);
    auto t1=Clock::now();
    middleout::Scalar<T>::decompress(encoded,data.size(),restored);
    auto t2=Clock::now();
    if(std::memcmp(data.data(),restored.data(),data.size()*sizeof(T))!=0)std::exit(5);
    encodeTimes.push_back(Micros(t1-t0).count());
    decodeTimes.push_back(Micros(t2-t1).count());
  }
  const auto raw=data.size()*sizeof(T);
  double e=median(encodeTimes),d=median(decodeTimes);
  std::cout<<"{\"series\":\""<<name<<"\",\"elements\":"<<data.size()
    <<",\"rawBytes\":"<<raw<<",\"compressedBytes\":"<<written
    <<",\"ratio\":"<<std::setprecision(5)<<double(raw)/written
    <<",\"encodeUsP50\":"<<std::setprecision(4)<<e
    <<",\"decodeUsP50\":"<<d
    <<",\"encodeGiBps\":"<<(raw/(e/1e6)/double(1ULL<<30))
    <<",\"decodeGiBps\":"<<(raw/(d/1e6)/double(1ULL<<30))
    <<",\"roundtrip\":true}\n";
  (void)antiOptimize;
}
int main(int argc,char**argv){
  if(argc>1)outputDirectory=argv[1];
  std::cout<<std::fixed;
  for(size_t length:{size_t(64),size_t(360),size_t(2400),size_t(100000)}){
    std::vector<double> cpu,thermal,sparse,random;
    std::vector<uint64_t> memory,packets;
    cpu.reserve(length);thermal.reserve(length);memory.reserve(length);
    sparse.reserve(length);random.reserve(length);packets.reserve(length);
    double temp=56;
    uint64_t used=13'000'000'000ULL,network=0;
    for(size_t i=0;i<length;i++){
      auto rng=nextRandom();
      // Rounded realistic sampling, bursts and long provider plateaus.
      cpu.push_back(std::round((18+7*std::sin(i/32.0)+((i%379)>365?60:0))*10)/10);
      if(i%4==0)temp=std::round((56+3*std::sin(i/40.0))*10)/10;
      thermal.push_back(temp);
      sparse.push_back(i%40<39?0.0:double(i)*.012);
      random.push_back(std::ldexp(double(rng>>11),-53));
      used+=((i%210)<130?4096:static_cast<uint64_t>(-4096));
      memory.push_back(used);
      if(i%7==0)network+=(rng&1023)+((i%149)>140?65'536:0);
      packets.push_back(network);
    }
    bench("cpu-f64",std::move(cpu));
    bench("thermal-f64",std::move(thermal));
    bench("sparse-f64",std::move(sparse));
    bench("random-f64",std::move(random));
    bench("memory-u64",std::move(memory));
    bench("network-u64",std::move(packets));
  }
}